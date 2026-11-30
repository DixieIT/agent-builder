import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentSystemContract } from "@/core/systems/agent-system.contract";
import { validateAgentSpec } from "@/core/agents/agent-spec";
import { CesAgentSystem } from "./ces-agent-system";
import { CesProjectReader } from "./ces-project-reader";

/** A small CX Agent Studio export, laid out as the console writes it: <zip>/<App>/app.json, agents/, tools/. */
let dir: string;
const DOC = "Finds an order.\n\nArgs:\n    order_id (str): The order number,\n        as the caller says it.\n    limit (Optional[int]): Max rows.\n\nReturns:\n    dict: the order.";

function write(relative: string, content: unknown) {
  const file = path.join(dir, "Shop", relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "ces-test-"));
  write("app.json", { displayName: "Shop", rootAgent: "Front", modelSettings: { model: "gemini-composite-v2", temperature: 0 }, globalInstruction: "global_instruction.txt", guardrails: ["Safety"] });
  write("global_instruction.txt", "Reply in Italian.");
  write("agents/Front/Front.json", {
    displayName: "Front",
    description: "Greets and routes.",
    instruction: "agents/Front/instruction.txt",
    tools: ["end_session", "lookup_order"],
    childAgents: ["Orders"],
    afterModelCallbacks: [{ pythonCode: "agents/Front/after_model_callbacks/01/python_code.py", description: "Strips markup." }],
  });
  write("agents/Front/instruction.txt", "Route the caller.");
  write("agents/Front/after_model_callbacks/01/python_code.py", "def strip(ctx): pass");
  write("guardrails/Safety/Safety.json", { displayName: "Safety", enabled: true, action: { transferAgent: { agent: "Orders" } }, llmPromptSecurity: { customPolicy: { prompt: "Flag jailbreaks." } } });
  write("agents/Orders/Orders.json", { displayName: "Orders", instruction: "agents/Orders/instruction.txt", tools: ["lookup_order"] });
  write("agents/Orders/instruction.txt", "Answer about orders.");
  write("tools/lookup_order/lookup_order.json", {
    displayName: "lookup_order",
    pythonFunction: { name: "lookup_order", pythonCode: "tools/lookup_order/python_function/python_code.py", description: DOC },
    timeout: "10s",
  });
  write("tools/lookup_order/python_function/python_code.py", `def lookup_order(order_id: str, filters: dict[str, Any], limit: Optional[int] = None) -> dict[str, Any]:\n    """${DOC}"""\n    return {}\n`);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

agentSystemContract("ces", async () => ({ system: new CesAgentSystem({ location: dir }) }));

describe("CesAgentSystem", () => {
  test("reads agents, tools, child agents and the global instruction", async () => {
    const front = await new CesAgentSystem({ location: dir }).describe("Front");
    expect(front.model).toBe("gemini-composite-v2");
    expect(front.instructions).toContain("Reply in Italian.");
    expect(front.instructions).toContain("Route the caller.");
    expect(front.subAgents).toEqual([{ id: "Orders", via: "childAgents" }]);
    // CES counts agent transfers among the tools, as its console does.
    expect(front.capabilities.map((c) => c.capability.id)).toEqual(["end_session", "lookup_order", "transfer_to_Orders"]);
    expect(front.capabilities[1].tools[0].tool.description).toStartWith("Finds an order.");
    expect(front.facts).toContainEqual({ label: "Root agent", value: "yes" });
    expect(front.callbacks).toEqual([{ hook: "afterModel", description: "Strips markup.", code: "def strip(ctx): pass" }]);
    expect(front.guardrails?.[0]).toMatchObject({ name: "Safety", description: "llmPromptSecurity → transferAgent" });
  });
});

describe("CesProjectReader", () => {
  test("converts agents to valid Goose specs keeping tools, callbacks and guardrails in x-ces", async () => {
    const { project, content } = await new CesProjectReader().read(dir);
    expect(project).toEqual({ name: "Shop", description: "Greets and routes.", systems: [] });

    const front = content.agents.find((a) => a.id === "front")!;
    expect(validateAgentSpec(front.spec).issues).toEqual([]);
    expect(front.spec).toMatchObject({ model: "google:gemini-composite-v2", instructions: ["Reply in Italian.", "Route the caller."], sub_recipes: [{ name: "Orders", path: "orders.yaml" }] });
    const ces = front.spec.runtime === "goose" ? front.spec["x-ces"]! : undefined;
    expect(ces?.tools.map((t) => [t.name, t.code !== undefined])).toEqual([["end_session", false], ["lookup_order", true]]);
    expect(ces?.tools[1].input_schema).toEqual({
      type: "object",
      properties: {
        order_id: { type: "string", description: "The order number, as the caller says it." },
        filters: { type: "object" },
        limit: { type: "integer", description: "Max rows." },
      },
      required: ["order_id", "filters"],
    });
    expect(content.agents.find((a) => a.id === "orders")!.spec).toMatchObject({ "x-ces": { transfers: [{ agent: "Front", relation: "parent" }] } });
    expect(ces?.callbacks).toEqual([{ hook: "afterModel", description: "Strips markup.", code: "def strip(ctx): pass" }]);
    expect(ces?.guardrails.map((g) => g.name)).toEqual(["Safety"]);
    // App guardrails apply to every agent, as the CES console shows them.
    expect(content.agents.find((a) => a.id === "orders")!.spec).toMatchObject({ "x-ces": { guardrails: [{ name: "Safety" }] } });
  });
});
