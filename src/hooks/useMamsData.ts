import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { generateHealth, type Agent, type Alert, type ActivityEntry } from "@/lib/mams-mock";
import {
  fetchActivity,
  fetchAgents,
  fetchAlerts,
  fetchRevenue,
  fetchSettings,
  saveSettings,
  simulateTick,
  type RevenueSummary,
  type Settings,
} from "@/lib/mams-db";
import { supabase } from "@/integrations/supabase/client";

export function useMamsData(canSimulate = false) {
  const queryClient = useQueryClient();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [health, setHealth] = useState({ cpu: 0, memory: 0, apiPerMin: 0, activeTasks: 0 });
  const [revenueSeries, setRevenueSeries] = useState<
    { date: string; revenue: number; target: number }[]
  >([]);
  const [revenue, setRevenue] = useState<RevenueSummary>({
    daily: 0,
    weekly: 0,
    monthly: 0,
    yearly: 0,
  });
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [ag, al, ac, rv, st] = await Promise.all([
        fetchAgents(),
        fetchAlerts(),
        fetchActivity(),
        fetchRevenue(),
        fetchSettings(),
      ]);
      setAgents(ag);
      setAlerts(al);
      setActivity(ac);
      setRevenue(rv.summary);
      setRevenueSeries(rv.series);
      setSettings(st);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo conectar con la base de datos");
    }
  }, []);

  // Supabase Realtime Subscription: Instant updates when DB changes
  useEffect(() => {
    setHealth(generateHealth());
    refresh();

    const channel = supabase
      .channel("mams-db-changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "agents" },
        () => void refresh(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "alerts" },
        () => void refresh(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "activity_log" },
        () => void refresh(),
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "pending_approvals" }, () => {
        void refresh();
        void queryClient.invalidateQueries({ queryKey: ["human-approvals"] });
      })
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "transactions" },
        () => void refresh(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "system_settings" },
        () => void refresh(),
      )
      .subscribe();

    let running = false;
    const intervalId = setInterval(async () => {
      setHealth(generateHealth());
      if (!canSimulate || running) return;
      running = true;
      try {
        const agents = await fetchAgents();
        await simulateTick(agents);
        await refresh();
      } catch {
        /* The server refuses execution while approval is pending. */
      } finally {
        running = false;
      }
    }, 6000);

    return () => {
      void supabase.removeChannel(channel);
      clearInterval(intervalId);
    };
  }, [refresh, canSimulate, queryClient]);

  const updateSettings = useCallback(
    async (patch: Partial<Settings>) => {
      await saveSettings(patch);
      refresh();
    },
    [refresh],
  );

  return {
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
  };
}
