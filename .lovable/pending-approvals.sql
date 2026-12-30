-- Additive upgrade of the existing queue. Legacy columns remain for compatibility.
CREATE TABLE IF NOT EXISTS public.user_roles (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 role text NOT NULL CHECK (role IN ('admin','owner')),
 UNIQUE(user_id, role)
);
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Read own approval role" ON public.user_roles FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
CREATE OR REPLACE FUNCTION public.can_review_approvals() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id = (select auth.uid()) AND role IN ('admin','owner'));
$$;
REVOKE ALL ON FUNCTION public.can_review_approvals() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_review_approvals() TO authenticated, service_role;

ALTER TABLE public.pending_approvals
 ADD COLUMN IF NOT EXISTS action_type text NOT NULL DEFAULT 'movimiento_fondos',
 ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS reviewer_comment text,
 ADD COLUMN IF NOT EXISTS is_retry_alternative boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS parent_approval_id uuid REFERENCES public.pending_approvals(id),
 ADD COLUMN IF NOT EXISTS adjustment_summary text,
 ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
 ADD COLUMN IF NOT EXISTS settings_patch jsonb,
 ADD COLUMN IF NOT EXISTS uses_real_funds boolean NOT NULL DEFAULT false;
UPDATE public.pending_approvals SET reason = action, created_at = requested_at, resolved_at = reviewed_at,
 status = CASE status WHEN 'pending' THEN 'pendiente' WHEN 'approved' THEN 'aprobado' WHEN 'rejected' THEN 'rechazado' ELSE status END;
ALTER TABLE public.pending_approvals ALTER COLUMN status SET DEFAULT 'pendiente';
ALTER TABLE public.pending_approvals ADD CONSTRAINT approval_status_valid CHECK (status IN ('pendiente','aprobado','rechazado'));
ALTER TABLE public.pending_approvals ADD CONSTRAINT approval_type_valid CHECK (action_type IN ('movimiento_fondos','gasto_campana','cambio_configuracion'));
ALTER TABLE public.pending_approvals ADD CONSTRAINT approval_amount_valid CHECK (amount >= 0);
COMMENT ON COLUMN public.pending_approvals.action IS 'DEPRECATED: use reason; retained for legacy compatibility';
COMMENT ON COLUMN public.pending_approvals.requested_at IS 'DEPRECATED: use created_at';
COMMENT ON COLUMN public.pending_approvals.reviewed_at IS 'DEPRECATED: use resolved_at';
ALTER TABLE public.agent_tasks ADD COLUMN IF NOT EXISTS approval_id uuid REFERENCES public.pending_approvals(id);
CREATE INDEX IF NOT EXISTS approvals_agent_idx ON public.pending_approvals(agent_id);
CREATE INDEX IF NOT EXISTS approvals_parent_idx ON public.pending_approvals(parent_approval_id);
CREATE INDEX IF NOT EXISTS approvals_status_date_idx ON public.pending_approvals(status, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS approvals_one_alternative_idx ON public.pending_approvals(parent_approval_id) WHERE is_retry_alternative;
CREATE INDEX IF NOT EXISTS tasks_approval_idx ON public.agent_tasks(approval_id);

-- Direct writes cannot bypass the workflow, even through the old dashboard API.
DO $$ DECLARE t text; p record; BEGIN
 FOREACH t IN ARRAY ARRAY['pending_approvals','transactions','system_settings','agent_tasks','agents','activity_log','alerts'] LOOP
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename=t LOOP
   EXECUTE format('DROP POLICY %I ON public.%I', p.policyname,t);
  END LOOP;
  EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON public.%I FROM anon, authenticated',t);
  EXECUTE format('GRANT SELECT ON public.%I TO authenticated',t);
  EXECUTE format('GRANT ALL ON public.%I TO service_role',t);
  IF t='pending_approvals' THEN
   EXECUTE format('REVOKE SELECT ON public.%I FROM anon',t);
   EXECUTE format('CREATE POLICY "Reviewers read queue" ON public.%I FOR SELECT TO authenticated USING ((select public.can_review_approvals()))',t);
  ELSE
   EXECUTE format('CREATE POLICY "Dashboard public read" ON public.%I FOR SELECT TO anon, authenticated USING (true)',t);
  END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.validate_approval_patch(p jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE k text; v jsonb; BEGIN
 IF p IS NULL OR jsonb_typeof(p) <> 'object' OR p='{}'::jsonb THEN RAISE EXCEPTION 'Invalid settings patch'; END IF;
 FOR k,v IN SELECT * FROM jsonb_each(p) LOOP
  IF k IN ('auto_approval_limit','human_approval_above','max_daily_budget','max_concurrent_agents') THEN
   IF jsonb_typeof(v)<>'number' OR (v::text)::numeric < 0 OR (v::text)::numeric > 100000000 THEN RAISE EXCEPTION 'Invalid numeric setting'; END IF;
   IF k='max_concurrent_agents' AND ((v::text)::numeric < 1 OR (v::text)::numeric <> trunc((v::text)::numeric)) THEN RAISE EXCEPTION 'Invalid concurrency'; END IF;
  ELSIF k='mode' THEN
   IF v #>> '{}' NOT IN ('Autónomo','Supervisado','Depuración') THEN RAISE EXCEPTION 'Invalid mode'; END IF;
  ELSIF k='kill_switch' THEN
   IF jsonb_typeof(v)<>'boolean' THEN RAISE EXCEPTION 'Invalid kill switch'; END IF;
  ELSE RAISE EXCEPTION 'Unknown setting'; END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.validate_approval_patch(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_agent_action(p_agent_id text, p_reason text, p_amount numeric DEFAULT 0, p_action_type text DEFAULT 'movimiento_fondos', p_real_funds boolean DEFAULT false, p_settings_patch jsonb DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a agents%ROWTYPE; s system_settings%ROWTYPE; q uuid; BEGIN
 IF NOT can_review_approvals() THEN RAISE EXCEPTION 'Administrator required'; END IF;
 IF length(trim(p_reason))=0 OR length(p_reason)>4000 OR p_amount IS NULL OR p_amount<0 OR p_amount>100000000 OR p_amount::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid proposal'; END IF;
 IF p_action_type NOT IN ('movimiento_fondos','gasto_campana','cambio_configuracion') THEN RAISE EXCEPTION 'Invalid action type'; END IF;
 SELECT * INTO s FROM system_settings WHERE id=1 FOR UPDATE;
 SELECT * INTO a FROM agents WHERE id=p_agent_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Agent not found'; END IF;
 IF EXISTS(SELECT 1 FROM pending_approvals WHERE agent_id=p_agent_id AND status='pendiente') THEN RAISE EXCEPTION 'Agent awaits human review'; END IF;
 IF p_action_type='cambio_configuracion' THEN PERFORM validate_approval_patch(p_settings_patch);
 ELSIF p_settings_patch IS NOT NULL THEN RAISE EXCEPTION 'Unexpected settings patch'; END IF;
 IF p_action_type<>'cambio_configuracion' AND (s.kill_switch OR a.paused) THEN RAISE EXCEPTION 'Execution paused'; END IF;
 IF p_amount>least(100,s.auto_approval_limit) OR p_real_funds OR p_action_type='cambio_configuracion' THEN
  INSERT INTO pending_approvals(agent_id,agent_name,action,reason,amount,action_type,uses_real_funds,settings_patch,status)
   VALUES(a.id,a.name,p_reason,p_reason,p_amount,p_action_type,p_real_funds,p_settings_patch,'pendiente') RETURNING id INTO q;
  INSERT INTO agent_tasks(agent_id,name,status,approval_id) VALUES(a.id,p_reason,'pausada por aprobación',q);
  UPDATE agents SET last_action='Esperando aprobación humana: '||p_reason,last_action_at=now(),status='idle' WHERE id=a.id;
  INSERT INTO activity_log(agent_id,agent_name,action) VALUES(a.id,a.name,'Solicitud de aprobación: '||p_reason);
 ELSE
  IF p_amount>0 THEN INSERT INTO transactions(agent_id,amount,description) VALUES(a.id,p_amount,p_reason); END IF;
  INSERT INTO agent_tasks(agent_id,name,status) VALUES(a.id,p_reason,'completada');
  UPDATE agents SET last_action=p_reason,last_action_at=now(),status='active' WHERE id=a.id;
  INSERT INTO activity_log(agent_id,agent_name,action) VALUES(a.id,a.name,p_reason);
 END IF;
 RETURN q;
END $$;

CREATE OR REPLACE FUNCTION public.resolve_human_approval(p_id uuid,p_decision text,p_comment text DEFAULT '')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r pending_approvals%ROWTYPE; s system_settings%ROWTYPE; alt uuid; reduced numeric; summary text; patch jsonb; BEGIN
 IF NOT can_review_approvals() THEN RAISE EXCEPTION 'Administrator required'; END IF;
 IF p_decision NOT IN ('aprobado','rechazado') OR length(coalesce(p_comment,''))>4000 THEN RAISE EXCEPTION 'Invalid decision'; END IF;
 IF p_decision='rechazado' AND length(trim(coalesce(p_comment,'')))=0 THEN RAISE EXCEPTION 'Reviewer comment required'; END IF;
 SELECT * INTO s FROM system_settings WHERE id=1 FOR UPDATE;
 SELECT * INTO r FROM pending_approvals WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR r.status<>'pendiente' THEN RAISE EXCEPTION 'Request already resolved or missing'; END IF;
 UPDATE pending_approvals SET status=p_decision,reviewer_comment=trim(p_comment),resolved_at=now(),reviewed_at=now(),reviewed_by=auth.uid()::text WHERE id=p_id;
 IF p_decision='aprobado' THEN
  IF r.action_type='cambio_configuracion' THEN
   PERFORM validate_approval_patch(r.settings_patch);
   UPDATE system_settings SET
    auto_approval_limit=coalesce((r.settings_patch->>'auto_approval_limit')::numeric,auto_approval_limit),
    human_approval_above=coalesce((r.settings_patch->>'human_approval_above')::numeric,human_approval_above),
    max_daily_budget=coalesce((r.settings_patch->>'max_daily_budget')::numeric,max_daily_budget),
    max_concurrent_agents=coalesce((r.settings_patch->>'max_concurrent_agents')::int,max_concurrent_agents),
    mode=coalesce(r.settings_patch->>'mode',mode),kill_switch=coalesce((r.settings_patch->>'kill_switch')::boolean,kill_switch),updated_at=now() WHERE id=1;
  ELSIF NOT r.uses_real_funds AND r.amount>0 THEN
   INSERT INTO transactions(agent_id,amount,description) VALUES(r.agent_id,r.amount,'[Aprobado] '||r.reason);
  END IF;
  -- Real-fund proposals are authorized, never misreported as executed external payments.
  UPDATE agent_tasks SET status=CASE WHEN r.uses_real_funds THEN 'autorizada; pendiente de ejecución externa' ELSE 'completada' END WHERE approval_id=p_id;
 ELSE
  UPDATE agent_tasks SET status='cancelada' WHERE approval_id=p_id;
  reduced=greatest(0,least(round(r.amount/2,2),100,s.auto_approval_limit,s.max_daily_budget));
  summary='Ajuste respecto a la propuesta anterior: '||trim(p_comment)||'. Presupuesto reducido de $'||r.amount||' a $'||reduced;
  patch=r.settings_patch;
  IF r.action_type='cambio_configuracion' THEN
   patch=jsonb_build_object('auto_approval_limit',least(s.auto_approval_limit,100),'human_approval_above',s.human_approval_above,'max_daily_budget',s.max_daily_budget,'max_concurrent_agents',s.max_concurrent_agents,'mode',s.mode,'kill_switch',s.kill_switch);
   summary='Ajuste respecto a la propuesta anterior: '||trim(p_comment)||'. Se mantienen los ajustes vigentes y el límite de auto-aprobación no supera $100.';
  END IF;
  INSERT INTO pending_approvals(agent_id,agent_name,action,reason,amount,action_type,status,is_retry_alternative,parent_approval_id,adjustment_summary,settings_patch,uses_real_funds)
   VALUES(r.agent_id,r.agent_name,summary,summary,reduced,r.action_type,'pendiente',true,r.id,summary,patch,r.uses_real_funds) RETURNING id INTO alt;
  IF r.agent_id IS NOT NULL THEN INSERT INTO agent_tasks(agent_id,name,status,approval_id) VALUES(r.agent_id,summary,'pausada por aprobación',alt); END IF;
 END IF;
 INSERT INTO activity_log(agent_id,agent_name,action) VALUES(r.agent_id,r.agent_name,CASE WHEN p_decision='aprobado' THEN 'Acción autorizada: ' ELSE 'Solicitud rechazada: ' END||r.reason||'. Notas: '||coalesce(p_comment,''));
 IF alt IS NOT NULL THEN INSERT INTO activity_log(agent_id,agent_name,action) VALUES(r.agent_id,r.agent_name,'Propuesta reformulada: '||summary); END IF;
 UPDATE agents SET status=CASE WHEN alt IS NULL THEN 'active' ELSE 'idle' END,last_action=CASE WHEN alt IS NULL THEN 'Acción autorizada: '||r.reason ELSE summary END,last_action_at=now() WHERE id=r.agent_id;
 RETURN alt;
END $$;

CREATE OR REPLACE FUNCTION public.approval_dashboard(p_status text DEFAULT 'pendiente',p_offset int DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
BEGIN
 IF NOT can_review_approvals() THEN RAISE EXCEPTION 'Administrator required'; END IF;
 IF p_status NOT IN ('todos','pendiente','aprobado','rechazado') OR p_offset<0 THEN RAISE EXCEPTION 'Invalid filter'; END IF;
 RETURN jsonb_build_object(
  'metrics',(SELECT jsonb_build_object('pending',count(*) FILTER(WHERE status='pendiente'),'heldFunds',coalesce(sum(amount) FILTER(WHERE status='pendiente'),0),'approved',count(*) FILTER(WHERE status='aprobado'),'reformulated',count(*) FILTER(WHERE is_retry_alternative)) FROM pending_approvals),
  'total',(SELECT count(*) FROM pending_approvals WHERE p_status='todos' OR status=p_status),
  'items',(SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]') FROM (SELECT * FROM pending_approvals WHERE p_status='todos' OR status=p_status ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET p_offset) q));
END $$;

CREATE OR REPLACE FUNCTION public.control_approval_agent(p_agent_id text,p_paused boolean DEFAULT NULL,p_force boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a agents%ROWTYPE; BEGIN
 IF NOT can_review_approvals() THEN RAISE EXCEPTION 'Administrator required'; END IF;
 SELECT * INTO a FROM agents WHERE id=p_agent_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Agent missing'; END IF;
 IF EXISTS(SELECT 1 FROM pending_approvals WHERE agent_id=p_agent_id AND status='pendiente') AND (p_force OR p_paused=false) THEN RAISE EXCEPTION 'Agent awaits human review'; END IF;
 IF p_force AND (a.paused OR (SELECT kill_switch FROM system_settings WHERE id=1)) THEN RAISE EXCEPTION 'Execution paused'; END IF;
 UPDATE agents SET paused=coalesce(p_paused,paused),forced_at=CASE WHEN p_force THEN now() ELSE forced_at END WHERE id=p_agent_id;
 INSERT INTO activity_log(agent_id,agent_name,action) VALUES(a.id,a.name,CASE WHEN p_force THEN 'Ejecución solicitada manualmente' WHEN p_paused THEN 'Pausado manualmente' ELSE 'Reanudado manualmente' END);
END $$;
REVOKE ALL ON FUNCTION public.submit_agent_action(text,text,numeric,text,boolean,jsonb),public.resolve_human_approval(uuid,text,text),public.approval_dashboard(text,int),public.control_approval_agent(text,boolean,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_agent_action(text,text,numeric,text,boolean,jsonb),public.resolve_human_approval(uuid,text,text),public.approval_dashboard(text,int),public.control_approval_agent(text,boolean,boolean) TO authenticated,service_role;
-- No owner role is assigned until Marcos identifies the intended account.
