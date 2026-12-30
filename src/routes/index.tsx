import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { fetchApprovalDashboard, fetchReviewerAccess } from "@/lib/approvals";
import { createFileRoute } from "@tanstack/react-router";
import { Header } from "@/components/mams/Header";
import { MetricCard } from "@/components/mams/MetricCard";
import { RevenueChart } from "@/components/mams/RevenueChart";
import { AgentGrid } from "@/components/mams/AgentGrid";
import { SystemHealth } from "@/components/mams/SystemHealth";
import { AutonomySettings } from "@/components/mams/AutonomySettings";
import { PendingApprovals } from "@/components/mams/PendingApprovals";
import { AlertsFeed } from "@/components/mams/AlertsFeed";
import { ActivityLog } from "@/components/mams/ActivityLog";
import { useMamsData } from "@/hooks/useMamsData";
import { TARGETS } from "@/lib/mams-mock";

export const Route = createFileRoute("/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { approvalStatus?: string; approvalPage?: number } => ({
    ...(typeof search["approvalStatus"] === "string"
      ? { approvalStatus: search["approvalStatus"] }
      : {}),
    ...(Number.isFinite(Number(search["approvalPage"]))
      ? { approvalPage: Number(search["approvalPage"]) }
      : {}),
  }),
  head: () => ({
    meta: [
      { property: "og:title", content: "MAMS — Cola de Aprobaciones Humanas" },
      {
        property: "og:description",
        content: "Supervisión humana, agentes y actividad del sistema MAMS.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "MAMS — Sistema Matricial Agéntico de Dinero" },
      {
        name: "description",
        content: "Panel en tiempo real para un sistema autónomo multi-agente de dinero.",
      },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const status = ["pendiente", "aprobado", "rechazado", "todos"].includes(
    search.approvalStatus ?? "",
  )
    ? search.approvalStatus!
    : "pendiente";
  const page = Math.max(1, Math.floor(search.approvalPage ?? 1));
  const access = useQuery({
    queryKey: ["approval-access"],
    queryFn: fetchReviewerAccess,
    retry: false,
  });
  const approvals = useQuery({
    queryKey: ["human-approvals", status, page],
    queryFn: () => fetchApprovalDashboard(status, page),
    enabled: access.data?.canReview === true,
    retry: false,
  });
  const {
    agents,
    alerts,
    activity,
    health,
    revenueSeries,
    revenue,
    settings,
    updateSettings,
    refresh,
    error,
  } = useMamsData(access.data?.canReview === true);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Header
        settings={settings}
        onChange={(p) => {
          void updateSettings(p)
            .then(async () => {
              toast.success("Cambio enviado a aprobación humana.");
              await queryClient.invalidateQueries({ queryKey: ["human-approvals"] });
            })
            .catch((e: unknown) =>
              toast.error(e instanceof Error ? e.message : "No se pudo solicitar el cambio."),
            );
        }}
        agents={agents}
        alerts={alerts}
        activity={activity}
        revenue={revenue}
        pendingApprovals={approvals.data?.items ?? []}
        canReview={access.data?.canReview === true}
        pendingCount={approvals.data?.metrics.pending}
      />
      {error && (
        <div className="mx-6 mt-4 rounded-md border border-destructive/50 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          Error de conexión con la base de datos: {error}
        </div>
      )}
      <main className="p-6 space-y-6 max-w-[1600px] mx-auto">
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricCard
            label="Ingresos Diarios"
            value={revenue.daily}
            target={TARGETS.daily}
            period="Hoy"
          />
          <MetricCard
            label="Ingresos Semanales"
            value={revenue.weekly}
            target={TARGETS.weekly}
            period="Esta semana"
          />
          <MetricCard
            label="Ingresos Mensuales"
            value={revenue.monthly}
            target={TARGETS.monthly}
            period="Este mes"
          />
          <MetricCard
            label="Ingresos Anuales"
            value={revenue.yearly}
            target={TARGETS.yearly}
            period="Este año"
          />
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2">
            <RevenueChart data={revenueSeries} />
          </div>
          <SystemHealth health={health} />
        </section>

        <section className="grid grid-cols-1 gap-4">
          <PendingApprovals
            data={approvals.data}
            status={status}
            page={page}
            onFilter={(approvalStatus) => {
              void navigate({ search: (prev) => ({ ...prev, approvalStatus, approvalPage: 1 }) });
            }}
            onPage={(approvalPage) => {
              void navigate({ search: (prev) => ({ ...prev, approvalPage }) });
            }}
            canReview={access.data?.canReview === true}
            signedIn={access.data?.signedIn === true}
            loading={access.isPending || approvals.isLoading}
            error={access.error?.message ?? approvals.error?.message ?? null}
            onRefresh={refresh}
          />
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2">
            <AgentGrid
              agents={agents}
              onChange={refresh}
              canReview={access.data?.canReview === true}
            />
          </div>
          <AutonomySettings
            settings={settings}
            canReview={access.data?.canReview === true}
            onSave={async (patch) => {
              await updateSettings(patch);
              await queryClient.invalidateQueries({ queryKey: ["human-approvals"] });
            }}
          />
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <AlertsFeed alerts={alerts} />
          <ActivityLog entries={activity} />
        </section>

        <footer className="text-center text-[11px] text-muted-foreground py-4">
          Panel MAMS · Actualización en tiempo real (Supabase Realtime) · Lovable Cloud · Módulo de
          Agentes Inteligentes
        </footer>
      </main>
    </div>
  );
}
