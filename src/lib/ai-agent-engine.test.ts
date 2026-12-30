import { describe, it, expect, vi } from "vitest";
import { executeAgentReasoning } from "./ai-agent-engine";
import type { Agent } from "./mams-mock";

describe("AI Agent Engine", () => {
  const mockAgent: Agent = {
    id: "sales",
    name: "Ventas",
    role: "Conversión de Ingresos",
    status: "active",
    lastAction: "",
    lastActionAt: Date.now(),
  };

  it("should generate a valid action result for an agent", async () => {
    const result = await executeAgentReasoning(mockAgent, 100, 1000);
    expect(result.action).toBeTypeOf("string");
    expect(result.action.length).toBeGreaterThan(0);
    expect(["active", "idle", "error"]).toContain(result.status);
  });

  it("should flag human approval if generated amount exceeds limits", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      const result = await executeAgentReasoning(mockAgent, 5000, 5000);
      expect(result.requiresHumanApproval).toBe(true);
      expect(result.approvalAmount).toBe(800);
      expect(result.amount).toBeUndefined();
    } finally {
      random.mockRestore();
    }
  });
});
