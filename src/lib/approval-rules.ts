import { z } from "zod";

export const approvalStatuses = ["pendiente", "aprobado", "rechazado"] as const;
export type ApprovalStatus = (typeof approvalStatuses)[number];
export type ActionType = "movimiento_fondos" | "gasto_campana" | "cambio_configuracion";
export const actionLabels: Record<ActionType, string> = {
  movimiento_fondos: "Movimiento de Fondos",
  gasto_campana: "Gasto Publicitario",
  cambio_configuracion: "Ajuste Crítico",
};
export const reviewerComment = z.string().trim().max(4000);
export function validateDecision(status: "aprobado" | "rechazado", comment: string) {
  const parsed = reviewerComment.parse(comment);
  if (status === "rechazado" && !parsed) throw new Error("Añade notas para solicitar un ajuste.");
  return parsed;
}
export function needsHumanApproval(
  amount: number,
  realFunds: boolean,
  criticalSettings: boolean,
  limit = 100,
) {
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Monto inválido");
  return amount > Math.min(100, limit) || realFunds || criticalSettings;
}
export function alternativeAmount(amount: number, limit: number, budget: number) {
  return Math.max(0, Math.min(Math.round(amount * 50) / 100, 100, limit, budget));
}
export const approvalSchema = z.object({
  id: z.string(),
  agent_id: z.string().nullable(),
  agent_name: z.string(),
  action_type: z.enum(["movimiento_fondos", "gasto_campana", "cambio_configuracion"]),
  amount: z.coerce.number().nullable(),
  reason: z.string(),
  reviewer_comment: z.string().nullable(),
  status: z.enum(approvalStatuses),
  is_retry_alternative: z.boolean(),
  parent_approval_id: z.string().nullable(),
  adjustment_summary: z.string().nullable(),
  created_at: z.string(),
  resolved_at: z.string().nullable(),
  uses_real_funds: z.boolean().optional(),
});
export type PendingApproval = z.infer<typeof approvalSchema>;
export const dashboardSchema = z.object({
  items: z.array(approvalSchema),
  total: z.coerce.number(),
  metrics: z.object({
    pending: z.coerce.number(),
    heldFunds: z.coerce.number(),
    approved: z.coerce.number(),
    reformulated: z.coerce.number(),
  }),
});
