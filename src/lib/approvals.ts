import { supabase } from "@/integrations/supabase/client";
import { dashboardSchema, validateDecision, type ActionType } from "./approval-rules";
import type { Settings } from "./mams-db";

// Narrow RPC boundary also allows the UI to compile while the additive Cloud upgrade is pending.
type ApprovalRpc =
  | "can_review_approvals"
  | "approval_dashboard"
  | "submit_agent_action"
  | "resolve_human_approval"
  | "control_approval_agent";
const rpcClient = supabase as unknown as {
  rpc: (
    name: ApprovalRpc,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};
export async function approvalRpc(name: ApprovalRpc, args?: Record<string, unknown>) {
  const { data, error } = await rpcClient.rpc(name, args);
  if (error)
    throw new Error(
      "No se pudo completar la operación en Lovable Cloud. Comprueba que esté activo y que el plan esté aplicado.",
    );
  return data;
}
export async function fetchReviewerAccess() {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return { signedIn: false, canReview: false };
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) return { signedIn: false, canReview: false };
  return { signedIn: true, canReview: (await approvalRpc("can_review_approvals")) === true };
}
export async function fetchApprovalDashboard(status: string, page: number) {
  return dashboardSchema.parse(
    await approvalRpc("approval_dashboard", { p_status: status, p_offset: (page - 1) * 20 }),
  );
}
export async function resolveApproval(
  id: string,
  decision: "aprobado" | "rechazado",
  comment: string,
) {
  return approvalRpc("resolve_human_approval", {
    p_id: id,
    p_decision: decision,
    p_comment: validateDecision(decision, comment),
  });
}
export async function submitAgentAction(
  agentId: string,
  reason: string,
  amount = 0,
  actionType: ActionType = "movimiento_fondos",
  realFunds = false,
  settingsPatch?: Partial<Settings>,
) {
  return approvalRpc("submit_agent_action", {
    p_agent_id: agentId,
    p_reason: reason,
    p_amount: amount,
    p_action_type: actionType,
    p_real_funds: realFunds,
    p_settings_patch: settingsPatch ?? null,
  });
}
