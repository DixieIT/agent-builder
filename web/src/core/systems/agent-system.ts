import type { Capability, CapabilityTool } from "@/core/capabilities/capability";
import type { ToolAccess } from "@/core/capabilities/lele-access";

/**
 * Read model for ANY agentic or multi-agent system (the builder's own store, lele, Goose recipes, a database
 * another platform keeps its agents in...). It is what the UI inspects; it never depends on one runtime's spec.
 */

export interface AgentSystemInfo {
  /** Stable id used in URLs, e.g. "builder", "lele", "deepgen". */
  id: string;
  label: string;
  /** Adapter kind, e.g. "builder-store", "lele", "postgres". */
  kind: string;
  /** Where the agents live: a folder, a database, a URL. */
  location: string;
  /** Whether the builder can edit these agents (an editor exists for their spec). */
  editable: boolean;
}

export interface AgentListing {
  id: string;
  name: string;
  description?: string;
  model?: string;
  capabilityCount: number;
  subAgentCount: number;
  /** Set when the agent couldn't be read. */
  problem?: string;
}

export interface AgentDescriptor {
  id: string;
  name: string;
  description?: string;
  model?: string;
  /** System prompt / instructions as the system stores them. */
  instructions?: string;
  capabilities: CapabilityView[];
  /** Knowledge the agent can load (SKILL.md documents, A2A card skills, playbooks...). Not tools. */
  skills?: { id: string; description: string }[];
  /** Voice channel settings (TTS voice, speaking rate, barge-in...). Empty when the system is text-only. */
  voice: Setting[];
  /** Policies checked on the conversation (CES guardrails...); `definition` is the native document. Empty when none. */
  guardrails: { name: string; description?: string; definition?: string }[];
  /** Code run around the agent's turns (CES before/after callbacks...), with its source. Empty when none. */
  callbacks: { hook: string; description?: string; code?: string }[];
  /** Agents this one can delegate to, by id in the same system (the multi-agent graph edges). */
  subAgents: SubAgentLink[];
  /** System-specific facts worth showing (runtime, profile, temperature, hidden...). */
  facts: Setting[];
  /** The agent as the system stores it, for "view source". */
  native?: { format: string; text: string };
  /** Builder editor URL path when the agent is editable here. */
  editPath?: string;
}

export interface Setting {
  label: string;
  value: string;
}

/**
 * The settings every agent shows, whatever system it comes from, in this order: the explorer's graph nodes and
 * the inspector tabs are built from it, so adapters only fill the descriptor and never decide the layout.
 */
export const AGENT_SECTIONS = [
  { key: "instructions", label: "Instructions" },
  { key: "voice", label: "Voice" },
  { key: "capabilities", label: "Tools" },
  { key: "guardrails", label: "Guardrails" },
  { key: "callbacks", label: "Callbacks" },
  { key: "sub-agents", label: "Sub-agents" },
] as const;

export type AgentSectionKey = (typeof AGENT_SECTIONS)[number]["key"];

/** Each section with its item count (undefined for text sections) and whether it holds anything. */
export function agentSections(agent: AgentDescriptor): { key: AgentSectionKey; label: string; count?: number; empty: boolean }[] {
  const counts: Record<AgentSectionKey, number | undefined> = {
    instructions: undefined,
    voice: undefined,
    capabilities: agent.capabilities.length,
    guardrails: agent.guardrails.length,
    callbacks: agent.callbacks.length,
    "sub-agents": agent.subAgents.length,
  };
  const empty: Record<AgentSectionKey, boolean> = {
    instructions: !agent.instructions,
    voice: agent.voice.length === 0,
    capabilities: agent.capabilities.length === 0,
    guardrails: agent.guardrails.length === 0,
    callbacks: agent.callbacks.length === 0,
    "sub-agents": agent.subAgents.length === 0,
  };
  return AGENT_SECTIONS.map(({ key, label }) => ({ key, label, count: counts[key], empty: empty[key] }));
}

export interface CapabilityView {
  capability: Capability;
  /** Per tool: whether this agent can call it. Unknown when the system can't tell without running the tool server. */
  tools: { tool: CapabilityTool; access: ToolAccess | "unknown" }[];
  /** e.g. "MCP server, inspect to list its tools" when tools aren't known yet. */
  note?: string;
  /** Present when the capability's tools can be listed live (an MCP server): what the inspector needs. */
  inspectable?: unknown;
}

export interface SubAgentLink {
  id: string;
  /** How the delegation is declared, e.g. "subagent tool", "sub_recipe". */
  via: string;
}
