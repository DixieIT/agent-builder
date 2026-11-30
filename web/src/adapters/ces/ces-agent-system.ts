import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { xCesView, type XCes } from "@/core/agents/x-ces";
import { AgentNotFoundError } from "@/core/shared/errors";
import type { AgentDescriptor, AgentListing, AgentSystemInfo } from "@/core/systems/agent-system";
import { inputSchema } from "./python-signature";
import type { AgentSystem } from "@/core/systems/agent-system.port";

export interface CesAgentSystemOptions {
  id?: string;
  /** An exported app: its folder (holding app.json, or one folder that does) or the exported .zip. */
  location: string;
  label?: string;
}

const RUNTIME = "ces";
/** Tools CES provides itself; an agent lists them by name but the export has no file for them. */
const BUILTIN_TOOLS = new Set(["end_session"]);
const CALLBACK_HOOKS = ["beforeAgent", "afterAgent", "beforeModel", "afterModel", "beforeTool", "afterTool"] as const;

interface Callback {
  pythonCode: string;
  description?: string;
}

export interface CesAgent {
  displayName: string;
  description?: string;
  instruction?: string;
  tools?: string[];
  childAgents?: string[];
  modelSettings?: { model?: string; temperature?: number };
  beforeAgentCallbacks?: Callback[];
  afterAgentCallbacks?: Callback[];
  beforeModelCallbacks?: Callback[];
  afterModelCallbacks?: Callback[];
  beforeToolCallbacks?: Callback[];
  afterToolCallbacks?: Callback[];
}

export interface CesTool {
  displayName: string;
  pythonFunction?: { name: string; description?: string; pythonCode?: string };
  timeout?: string;
  executionType?: string;
}

export interface CesApp {
  displayName: string;
  rootAgent?: string;
  modelSettings?: { model?: string; temperature?: number };
  globalInstruction?: string;
  guardrails?: string[];
  languageSettings?: { defaultLanguageCode?: string };
  audioProcessingConfig?: Record<string, unknown>;
}

export interface Export {
  root: string;
  app: CesApp;
  globalInstruction?: string;
  agents: Map<string, { raw: CesAgent; text: string }>;
  tools: Map<string, CesTool>;
  /** guardrails/<name>/<name>.json by display name. */
  guardrails: Map<string, Record<string, unknown>>;
}

/**
 * An AgentSystem over an app exported from Google CX Agent Studio (Customer Engagement Suite): app.json,
 * agents/<name>/<name>.json + instruction.txt, tools/<name>/<name>.json (Python function tools). Read-only.
 */
export class CesAgentSystem implements AgentSystem {
  private readonly id: string;
  private readonly location: string;
  private readonly label?: string;
  private loaded?: Export;

  constructor(options: CesAgentSystemOptions) {
    this.id = options.id ?? "ces";
    this.location = path.resolve(options.location);
    this.label = options.label;
  }

  info(): AgentSystemInfo {
    return { id: this.id, label: this.label ?? `CES · ${path.basename(this.location).replace(/\.zip$/i, "")}`, kind: RUNTIME, location: this.location, editable: false };
  }

  async list(): Promise<AgentListing[]> {
    const exp = this.load();
    return [...exp.agents.keys()].map((id) => {
      const agent = this.toDescriptor(id, exp);
      return { id, name: agent.name, description: agent.description, model: agent.model, capabilityCount: agent.capabilities.length, subAgentCount: agent.subAgents.length };
    });
  }

  async describe(id: string): Promise<AgentDescriptor> {
    const exp = this.load();
    if (!exp.agents.has(id)) throw new AgentNotFoundError(id);
    return this.toDescriptor(id, exp);
  }

  // ponytail: read once per process; restart (or re-add the system) after re-exporting.
  private load(): Export {
    return (this.loaded ??= readExport(appRoot(this.location)));
  }

  private toDescriptor(id: string, exp: Export): AgentDescriptor {
    const { raw, text } = exp.agents.get(id)!;
    const temperature = raw.modelSettings?.temperature ?? exp.app.modelSettings?.temperature;
    const facts: { label: string; value: string }[] = [];
    if (exp.app.rootAgent === id) facts.push({ label: "Root agent", value: "yes" });
    if (temperature !== undefined) facts.push({ label: "Temperature", value: String(temperature) });
    if (exp.app.languageSettings?.defaultLanguageCode) facts.push({ label: "Language", value: exp.app.languageSettings.defaultLanguageCode });

    return {
      id,
      name: raw.displayName,
      description: raw.description,
      model: raw.modelSettings?.model ?? exp.app.modelSettings?.model,
      instructions: cesInstructions(raw, exp).join("\n\n") || undefined,
      ...xCesView(cesBlock(raw, exp)),
      subAgents: (raw.childAgents ?? []).filter((child) => exp.agents.has(child)).map((child) => ({ id: child, via: "childAgents" })),
      facts,
      native: { format: "ces-agent.json", text },
    };
  }
}

/** Global instruction, then the agent's own. */
export function cesInstructions(raw: CesAgent, exp: Export): string[] {
  const own = raw.instruction ? readText(exp, raw.instruction)?.trim() : undefined;
  return [exp.globalInstruction, own].filter((text): text is string => Boolean(text));
}

/** The agent's tools and callbacks, plus the app voice and guardrails, with their code: the `x-ces` block. */
export function cesBlock(raw: CesAgent, exp: Export): XCes {
  const tools: XCes["tools"] = (raw.tools ?? []).map((name) => {
    const tool = exp.tools.get(name);
    const fn = tool?.pythonFunction;
    if (!tool || !fn) return { name, description: BUILTIN_TOOLS.has(name) ? "CES built-in tool" : `Not in the export (tools/${name}).` };
    const code = fn.pythonCode ? readText(exp, fn.pythonCode) : undefined;
    const description = fn.description?.trim() ?? "";
    return {
      name,
      description,
      input_schema: code ? inputSchema(code, fn.name, description) : undefined,
      code: code ?? "",
      timeout: tool.timeout,
      execution: tool.executionType,
    };
  });
  const callbacks: XCes["callbacks"] = CALLBACK_HOOKS.flatMap((hook) =>
    (raw[`${hook}Callbacks`] ?? []).map((c) => ({ hook, description: c.description ?? "", code: readText(exp, c.pythonCode) ?? `# missing: ${c.pythonCode}` })),
  );
  // App-level in CES: they apply to every agent, as the CES console shows them on each.
  const guardrails: XCes["guardrails"] = (exp.app.guardrails ?? []).map((name) => ({ name, definition: exp.guardrails.get(name) ?? { missing: `guardrails/${name} not in the export` } }));
  const parents = [...exp.agents.values()].filter(({ raw: other }) => other.childAgents?.includes(raw.displayName));
  const transfers: XCes["transfers"] = [
    ...(raw.childAgents ?? []).filter((child) => exp.agents.has(child)).map((agent) => ({ agent, relation: "child" as const })),
    ...parents.map(({ raw: parent }) => ({ agent: parent.displayName, relation: "parent" as const })),
  ];
  return { tools, transfers, callbacks, guardrails, voice: exp.app.audioProcessingConfig };
}

/** The folder holding app.json: the location itself, its only subfolder, or the same inside an extracted zip. */
export function appRoot(location: string, extractTo?: string): string {
  let dir = location;
  if (statSync(location).isFile()) {
    // ponytail: the system `unzip` binary, a JS unzip dependency if it must run where unzip is missing.
    dir = extractTo ?? mkdtempSync(path.join(os.tmpdir(), "ces-"));
    execFileSync("unzip", ["-q", location, "-d", dir]);
  }
  if (existsSync(path.join(dir, "app.json"))) return dir;
  const inner = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(path.join(dir, e.name, "app.json")));
  if (inner.length === 1) return path.join(dir, inner[0].name);
  throw new Error(`${location} is not a CX Agent Studio export: no app.json found.`);
}

export function readExport(root: string): Export {
  const app = JSON.parse(readFileSync(path.join(root, "app.json"), "utf8")) as CesApp;
  const exp: Export = { root, app, agents: new Map(), tools: new Map(), guardrails: new Map() };
  exp.globalInstruction = app.globalInstruction ? readText(exp, app.globalInstruction)?.trim() : undefined;
  for (const [name, text] of jsonFiles(root, "agents")) {
    const raw = JSON.parse(text) as CesAgent;
    exp.agents.set(raw.displayName ?? name, { raw, text });
  }
  for (const [name, text] of jsonFiles(root, "tools")) {
    const raw = JSON.parse(text) as CesTool;
    exp.tools.set(raw.displayName ?? name, raw);
  }
  for (const [name, text] of jsonFiles(root, "guardrails")) {
    const raw = JSON.parse(text) as Record<string, unknown>;
    exp.guardrails.set(typeof raw.displayName === "string" ? raw.displayName : name, raw);
  }
  return exp;
}

/** <root>/<dir>/<name>/<name>.json for every <name>. */
function jsonFiles(root: string, dir: string): [string, string][] {
  const base = path.join(root, dir);
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(base, e.name, `${e.name}.json`)))
    .map((e) => [e.name, readFileSync(path.join(base, e.name, `${e.name}.json`), "utf8")]);
}

/** A file the export references by path relative to the app root. */
export function readText(exp: Export, relative: string): string | undefined {
  const file = path.join(exp.root, relative);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}
