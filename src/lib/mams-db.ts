import { supabase } from "@/integrations/supabase/client";
import type { Agent, Alert, ActivityEntry, Severity, AgentStatus } from "@/lib/mams-mock";
import { executeAgentReasoning } from "@/lib/ai-agent-engine";
import { approvalRpc, submitAgentAction } from "./approvals";
export type { PendingApproval } from "./approval-rules";

export type Mode = "Autónomo" | "Supervisado" | "Depuración";

export interface Settings {
  auto_approval_limit: number;
  human_approval_above: number;
  max_daily_budget: number;
  max_concurrent_agents: number;
  mode: Mode;
  kill_switch: boolean;
}

export interface AgentTask {
  id: string;
  name: string;
  status: string;
  ts: number;
}

export interface RevenueSummary {
  daily: number;
  weekly: number;
  monthly: number;
  yearly: number;
}

const ts = (s: string) => new Date(s).getTime();

export async function fetchAgents(): Promise<Agent[]> {
  const { data, error } = await supabase.from("agents").select("*").order("sort_order");
  if (error) throw error;
  return data.map((a) => ({
    id: a.id,
    name: a.name,
    role: a.role,
    status: a.status as AgentStatus,
    paused: a.paused,
    forcedAt: a.forced_at ? ts(a.forced_at) : undefined,
    lastAction: a.last_action,
    lastActionAt: ts(a.last_action_at),
  }));
}

export async function fetchAlerts(): Promise<Alert[]> {
  const { data, error } = await supabase
    .from("alerts")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) throw error;
  return data.map((a) => ({
    id: a.id,
    severity: a.severity as Severity,
    message: a.message,
    ts: ts(a.created_at),
  }));
}

export async function fetchActivity(): Promise<ActivityEntry[]> {
  const { data, error } = await supabase
    .from("activity_log")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(30);
  if (error) throw error;
  return data.map((a) => ({
    id: a.id,
    agent: a.agent_name,
    action: a.action,
    ts: ts(a.created_at),
  }));
}

export async function fetchSettings(): Promise<Settings> {
  const { data, error } = await supabase.from("system_settings").select("*").eq("id", 1).single();
  if (error) throw error;
  return {
    auto_approval_limit: Number(data.auto_approval_limit),
    human_approval_above: Number(data.human_approval_above),
    max_daily_budget: Number(data.max_daily_budget),
    max_concurrent_agents: data.max_concurrent_agents,
    mode: data.mode as Mode,
    kill_switch: data.kill_switch,
  };
}

export async function saveSettings(patch: Partial<Settings>) {
  await submitAgentAction(
    "director",
    `Cambio solicitado de configuración: ${JSON.stringify(patch)}`,
    0,
    "cambio_configuracion",
    false,
    patch,
  );
}

export async function fetchRevenue(): Promise<{
  summary: RevenueSummary;
  series: { date: string; revenue: number; target: number }[];
}> {
  const { data, error } = await supabase.rpc("revenue_overview");
  if (error) throw error;
  const d = data as unknown as {
    daily: number;
    weekly: number;
    monthly: number;
    yearly: number;
    series: { day: string; revenue: number }[];
  };
  return {
    summary: {
      daily: Math.round(Number(d.daily)),
      weekly: Math.round(Number(d.weekly)),
      monthly: Math.round(Number(d.monthly)),
      yearly: Math.round(Number(d.yearly)),
    },
    series: (d.series ?? []).map((p) => ({
      date: new Date(p.day + "T12:00:00").toLocaleDateString("es-ES", {
        month: "short",
        day: "numeric",
      }),
      revenue: Math.round(Number(p.revenue)),
      target: 333,
    })),
  };
}

export async function fetchAgentTasks(agentId: string): Promise<AgentTask[]> {
  const { data, error } = await supabase
    .from("agent_tasks")
    .select("*")
    .eq("agent_id", agentId)
    .order("created_at", { ascending: false })
    .limit(8);
  if (error) throw error;
  return data.map((t) => ({ id: t.id, name: t.name, status: t.status, ts: ts(t.created_at) }));
}

export async function setAgentPaused(agent: Agent, paused: boolean) {
  await approvalRpc("control_approval_agent", {
    p_agent_id: agent.id,
    p_paused: paused,
    p_force: false,
  });
}

export async function forceAgentRun(agent: Agent) {
  await approvalRpc("control_approval_agent", {
    p_agent_id: agent.id,
    p_paused: null,
    p_force: true,
  });
  const result = await executeAgentReasoning(agent, 100, 1000);
  await submitAgentAction(
    agent.id,
    result.action,
    result.approvalAmount ?? result.amount ?? 0,
    agent.id === "marketer" ? "gasto_campana" : "movimiento_fondos",
  );
}

export async function simulateTick(agents: Agent[]) {
  const settings = await fetchSettings();
  if (settings.kill_switch) return;
  const candidates = agents.filter((a) => !a.paused);
  if (!candidates.length) return;
  const agent = candidates[Math.floor(Math.random() * candidates.length)];
  const result = await executeAgentReasoning(
    agent,
    Math.min(100, settings.auto_approval_limit),
    settings.human_approval_above,
  );
  await submitAgentAction(
    agent.id,
    result.action,
    result.approvalAmount ?? result.amount ?? 0,
    agent.id === "marketer" ? "gasto_campana" : "movimiento_fondos",
  );
}
