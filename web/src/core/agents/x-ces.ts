import { z } from "zod";
import type { Capability } from "@/core/capabilities/capability";
import type { JsonSchemaObject } from "@/core/tools/tool-inspector.port";
import type { AgentDescriptor, CapabilityView, Setting } from "@/core/systems/agent-system";

/**
 * `x-ces`: what an agent imported from Google CX Agent Studio carries that Goose can't run (yet): its Python
 * function tools, its callbacks and the app voice and guardrails (they apply to every agent), each with its code or definition.
 * Kept verbatim so nothing of the original app is lost; Goose export ignores it.
 */
export const xCesSchema = z.strictObject({
  tools: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        description: z.string().default(""),
        input_schema: z.record(z.string(), z.unknown()).optional(),
        /** Python source; absent for CES built-in tools (end_session). */
        code: z.string().optional(),
        timeout: z.string().optional(),
        execution: z.string().optional(),
      }),
    )
    .default([]),
  /** Agents this one can hand the conversation to (CES lists them among its tools): its child agents and its parent. */
  transfers: z.array(z.strictObject({ agent: z.string().min(1), relation: z.enum(["child", "parent"]) })).default([]),
  callbacks: z.array(z.strictObject({ hook: z.string().min(1), description: z.string().default(""), code: z.string() })).default([]),
  /** App voice settings (audioProcessingConfig): TTS voice per language, speaking rate, barge-in, inactivity timeout. */
  voice: z.record(z.string(), z.unknown()).optional(),
  /** App guardrails as CES defines them (llmPromptSecurity, contentFilter, ... plus the action taken). */
  guardrails: z.array(z.strictObject({ name: z.string().min(1), definition: z.record(z.string(), z.unknown()) })).default([]),
});

export type XCes = z.infer<typeof xCesSchema>;

/** The explorer's view of an `x-ces` block: one capability per tool, callbacks and guardrails with their source. */
export function xCesView(block: XCes): Pick<AgentDescriptor, "capabilities" | "callbacks" | "guardrails" | "voice"> {
  const capabilities: CapabilityView[] = block.tools.map((tool) => {
    const capability: Capability = {
      id: tool.name,
      runtime: "ces",
      description: tool.code === undefined ? "CES built-in tool" : tool.description.split("\n")[0],
      tools: [
        {
          name: tool.name,
          description: tool.description || undefined,
          inputSchema: tool.input_schema as JsonSchemaObject | undefined,
          code: tool.code,
          deferred: false,
          group: tool.name,
        },
      ],
    };
    const note = [tool.execution, tool.timeout && `timeout ${tool.timeout}`].filter(Boolean).join(", ") || undefined;
    return { capability, tools: capability.tools.map((t) => ({ tool: t, access: "granted" as const })), note };
  });
  for (const transfer of block.transfers) {
    const name = `transfer_to_${transfer.agent}`;
    const description = `Hands the conversation to ${transfer.agent} (${transfer.relation} agent).`;
    const capability: Capability = { id: name, runtime: "ces", description, tools: [{ name, description, deferred: false, group: name }] };
    capabilities.push({ capability, tools: capability.tools.map((t) => ({ tool: t, access: "granted" as const })), note: "CES agent transfer" });
  }
  return {
    capabilities,
    voice: block.voice ? voiceSettings(block.voice) : [],
    callbacks: block.callbacks.map((c) => ({ hook: c.hook, description: c.description || undefined, code: c.code })),
    guardrails: block.guardrails.map((g) => ({ name: g.name, description: guardrailSummary(g.definition), definition: JSON.stringify(g.definition, null, 2) })),
  };
}

function guardrailSummary(definition: Record<string, unknown>): string {
  const kind = Object.keys(definition).find((key) => !["name", "displayName", "enabled", "action", "description"].includes(key));
  const action = definition.action && typeof definition.action === "object" ? Object.keys(definition.action)[0] : undefined;
  return [kind, action && `→ ${action}`, definition.enabled === false && "(disabled)"].filter(Boolean).join(" ");
}

/** audioProcessingConfig flattened to label/value rows: "Voice (it-IT)", "Speaking rate (it-IT)", "Barge-in awareness"... */
function voiceSettings(config: Record<string, unknown>): Setting[] {
  const rows: Setting[] = [];
  const voices = (config.synthesizeSpeechConfigs ?? {}) as Record<string, { voice?: string; speakingRate?: number }>;
  for (const [language, tts] of Object.entries(voices)) {
    if (tts.voice) rows.push({ label: `Voice (${language})`, value: tts.voice });
    if (tts.speakingRate !== undefined) rows.push({ label: `Speaking rate (${language})`, value: String(tts.speakingRate) });
  }
  const bargeIn = config.bargeInConfig as Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(bargeIn ?? {})) rows.push({ label: humanize(key), value: String(value) });
  for (const [key, value] of Object.entries(config)) {
    if (key !== "synthesizeSpeechConfigs" && key !== "bargeInConfig") rows.push({ label: humanize(key), value: typeof value === "object" ? JSON.stringify(value) : String(value) });
  }
  return rows;
}

function humanize(key: string): string {
  const words = key.replace(/([A-Z])/g, " $1").toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
