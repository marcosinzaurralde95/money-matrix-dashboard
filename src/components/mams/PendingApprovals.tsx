import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, X, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { actionLabels, type PendingApproval, type dashboardSchema } from "@/lib/approval-rules";
import { resolveApproval } from "@/lib/approvals";
import type { z } from "zod";

type Dashboard = z.infer<typeof dashboardSchema>;
const notesLabel =
  "Notas u observaciones del revisor (opcional al aprobar, obligatoria al rechazar)";
const money = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const filters = [
  { value: "pendiente", label: "Pendientes" },
  { value: "aprobado", label: "Aprobadas" },
  { value: "rechazado", label: "Rechazadas" },
  { value: "todos", label: "Todas" },
];

export function PendingApprovals({
  data,
  status,
  page,
  onFilter,
  onPage,
  canReview,
  signedIn,
  loading,
  error,
  onRefresh,
}: {
  data: Dashboard | undefined;
  status: string;
  page: number;
  onFilter: (status: string) => void;
  onPage: (page: number) => void;
  canReview: boolean;
  signedIn: boolean;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState<Record<string, string>>({});
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({
      id,
      decision,
      comment,
    }: {
      id: string;
      decision: "aprobado" | "rechazado";
      comment: string;
    }) => resolveApproval(id, decision, comment),
    onSuccess: async (_, args) => {
      toast.success(
        args.decision === "aprobado"
          ? "Acción autorizada. El agente reanudará la tarea de inmediato."
          : "Solicitud rechazada. El agente preparará una alternativa dentro de los límites.",
      );
      setNotes((current) => ({ ...current, [args.id]: "" }));
      await queryClient.invalidateQueries({ queryKey: ["human-approvals"] });
      onRefresh();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "No se pudo resolver la solicitud."),
  });
  const decide = (item: PendingApproval, decision: "aprobado" | "rechazado") => {
    const comment = (notes[item.id] ?? "").trim();
    if (decision === "rechazado" && !comment) {
      setValidation((v) => ({ ...v, [item.id]: "Añade notas para solicitar un ajuste." }));
      return;
    }
    setValidation((v) => ({ ...v, [item.id]: "" }));
    mutation.mutate({ id: item.id, decision, comment });
  };
  const metrics = [
    {
      label: "Pendientes de Revisión",
      value: data?.metrics.pending,
      highlight: (data?.metrics.pending ?? 0) > 0,
    },
    { label: "Fondos en Espera", value: data ? money(data.metrics.heldFunds) : undefined },
    { label: "Aprobadas", value: data?.metrics.approved },
    { label: "Reformuladas tras Rechazo", value: data?.metrics.reformulated },
  ];
  return (
    <Card className="bg-card border-border shadow-sm">
      <CardHeader className="border-b border-border/40">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle
            role="heading"
            aria-level={2}
            className="text-sm font-semibold flex items-center gap-2"
          >
            <ShieldAlert className="size-4 text-amber-500" />
            Cola de Aprobaciones Humanas
          </CardTitle>
          <Badge variant="outline" className="text-amber-500 border-amber-500/30">
            {data ? `${data.metrics.pending} pendientes` : "— pendientes"}
          </Badge>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-4">
          {metrics.map((metric) => (
            <div
              key={metric.label}
              className={`rounded-lg border p-3 ${metric.highlight ? "border-amber-500/40 bg-amber-500/10" : "border-border bg-background/40"}`}
            >
              <p className="text-xs text-muted-foreground">{metric.label}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{metric.value ?? "—"}</p>
            </div>
          ))}
        </div>
      </CardHeader>
      <CardContent className="pt-4 space-y-4">
        <div
          role="group"
          aria-label="Filtrar solicitudes por estado"
          className="flex flex-wrap gap-2"
        >
          {filters.map((f) => (
            <Button
              key={f.value}
              size="sm"
              variant={status === f.value ? "default" : "outline"}
              aria-pressed={status === f.value}
              onClick={() => onFilter(f.value)}
            >
              {f.label}
            </Button>
          ))}
        </div>
        {!canReview && !loading && (
          <p className="text-sm text-muted-foreground" role="status">
            {signedIn
              ? "Tu cuenta no tiene permisos para revisar solicitudes. Solo el propietario/administrador puede aprobar o rechazar."
              : "Inicia sesión con la cuenta del propietario/administrador para revisar solicitudes. El acceso de aprobación está protegido."}
          </p>
        )}
        {loading && (
          <p role="status" className="text-sm text-muted-foreground">
            Comprobando acceso y solicitudes…
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {data && data.items.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {status === "pendiente"
              ? "No hay solicitudes pendientes. Todos los agentes operan dentro de los márgenes autorizados."
              : "No hay solicitudes con este estado."}
          </p>
        )}
        {data?.items.map((item) => (
          <article
            key={item.id}
            aria-label={`Solicitud de ${item.agent_name}`}
            className={`rounded-lg border p-4 space-y-3 ${item.status === "pendiente" ? "border-amber-500/30 bg-amber-500/5" : "border-border"}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  aria-hidden="true"
                  className="rounded-full bg-muted size-8 grid place-items-center text-xs shrink-0"
                >
                  {item.agent_name.slice(0, 2)}
                </span>
                <h4 className="font-semibold text-sm">{item.agent_name}</h4>
                <Badge variant="secondary">{actionLabels[item.action_type]}</Badge>
              </div>
              <Badge variant="outline">
                {item.status === "pendiente"
                  ? "Pendiente"
                  : item.status === "aprobado"
                    ? "Aprobado"
                    : "Rechazado"}
              </Badge>
            </div>
            <p className="text-sm">
              Monto solicitado:{" "}
              <strong className="tabular-nums">
                {item.action_type === "cambio_configuracion"
                  ? "No aplica"
                  : money(item.amount ?? 0)}
              </strong>
            </p>
            <div className="text-sm">
              <p className="text-muted-foreground">Justificación del agente:</p>
              <p className="mt-1 wrap-break-word">{item.reason}</p>
            </div>
            {item.is_retry_alternative && (
              <div className="text-sm space-y-1">
                <Badge variant="secondary">Propuesta reformulada</Badge>
                <p>Ajuste realizado: {item.adjustment_summary}</p>
                <p className="text-xs text-muted-foreground">
                  Solicitud anterior: {item.parent_approval_id}
                </p>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {new Date(item.created_at).toLocaleString("es-ES")}
              {item.resolved_at &&
                ` · Resuelta: ${new Date(item.resolved_at).toLocaleString("es-ES")}`}
            </p>
            {item.status === "pendiente" ? (
              <>
                <label htmlFor={`notes-${item.id}`} className="block text-xs text-muted-foreground">
                  {notesLabel}
                </label>
                <Textarea
                  id={`notes-${item.id}`}
                  value={notes[item.id] ?? ""}
                  maxLength={4000}
                  disabled={mutation.isPending || !canReview}
                  onChange={(e) => {
                    setNotes((n) => ({ ...n, [item.id]: e.target.value }));
                    setValidation((v) => ({ ...v, [item.id]: "" }));
                  }}
                  aria-invalid={!!validation[item.id]}
                  aria-describedby={validation[item.id] ? `validation-${item.id}` : undefined}
                />
                {validation[item.id] && (
                  <p id={`validation-${item.id}`} role="alert" className="text-xs text-destructive">
                    {validation[item.id]}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    className="bg-emerald-600 text-white hover:bg-emerald-700"
                    disabled={!canReview || mutation.isPending}
                    onClick={() => decide(item, "aprobado")}
                  >
                    <Check className="size-4" />
                    Aprobar acción
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-destructive border-destructive/40"
                    disabled={!canReview || mutation.isPending}
                    onClick={() => decide(item, "rechazado")}
                  >
                    <X className="size-4" />
                    Rechazar y solicitar ajuste
                  </Button>
                </div>
                {mutation.isPending && mutation.variables.id === item.id && (
                  <p role="status" className="text-xs text-muted-foreground">
                    Registrando decisión…
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Notas del revisor: {item.reviewer_comment || "Sin observaciones"}
              </p>
            )}
          </article>
        ))}
        {data && data.total > 20 && (
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => onPage(page - 1)}
            >
              Anterior
            </Button>
            <span className="text-xs">
              Página {page} · {data.total} solicitudes
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={page * 20 >= data.total}
              onClick={() => onPage(page + 1)}
            >
              Siguiente
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
