import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import postgres from "postgres";
import type { Capability } from "@/core/capabilities/capability";
import { AgentNotFoundError, RuntimeUnavailableError } from "@/core/shared/errors";
import type { AgentDescriptor, AgentListing, AgentSystemInfo, CapabilityView, Setting } from "@/core/systems/agent-system";
import type { AgentSystem } from "@/core/systems/agent-system.port";
import type { JsonSchemaObject } from "@/core/tools/tool-inspector.port";

/** One row of LiteLLM_AgentsTable joined with its LiteLLM_ObjectPermissionTable row. */
export interface DeepgenAgentRow {
  agent_id: string;
  agent_name: string;
  litellm_params: { model?: string; deepgen?: DeepgenBlock } | null;
  agent_card_params: { description?: string; skills?: { id: string; name?: string; description?: string }[] } | null;
  mcp_servers: string[] | null;
  mcp_tool_permissions: Record<string, string[]> | null;
  updated_at: Date | string | null;
  updated_by: string | null;
  spend: number | null;
}

/** What deepgen keeps in `litellm_params.deepgen` (deploy/k8s/seed.py, catalog.agent_files). */
interface DeepgenBlock {
  model?: string;
  models?: string[];
  tools?: string[];
  skills?: Record<string, string>;
  thinking?: string | null;
  instructions?: string;
  source?: { tree?: string; commit?: string; dirty?: boolean; seeded_at?: string };
}

/** A tool as its gate lists it; the schema only when read from the gate itself. */
export interface DeepgenTool {
  name: string;
  description?: string;
  inputSchema?: JsonSchemaObject;
}

/**
 * A capability as deepgen defines it: in the gate that serves it (services/<gate>/src/<gate>/capabilities/<name>/),
 * served as the MCP resource capability://<slug>, its manifest. Everything an agent that holds it is given.
 */
export interface DeepgenCapability {
  name: string;
  /** The MCP catalogue's servers that serve it: the gate's, and a listing slice of its own for cgate's. */
  servers: { id?: string; name: string }[];
  description: string;
  /** Held from the first request (python_sandbox); every other capability is loaded on demand. */
  eager: boolean;
  tools: DeepgenTool[];
  guidance: string;
  /** `<id>/SKILL.md` -> text. */
  skills: Record<string, string>;
  /** The model-facing texts, by file stem. */
  texts: Record<string, string>;
}

/** Every capability the gates serve, by name, where they were read, and what could not be read. */
export interface DeepgenCatalogue {
  capabilities: Map<string, DeepgenCapability>;
  /** "gateway": read live from the gates; "checkout": from a deepgen checkout's files, without the gates. */
  source: "gateway" | "checkout" | "none";
  problems: string[];
  providers?: Map<string, string>;
}

export interface DeepgenAgentSystemOptions {
  id?: string;
  /** LiteLLM's Postgres, e.g. postgresql://litellm:<password>@127.0.0.1:55432/litellm (a port-forward). */
  url: string;
  label?: string;
  /** Reads the rows; default queries `url`. Tests pass their own. */
  rows?: () => Promise<DeepgenAgentRow[]>;
  /**
   * LiteLLM's proxy, whose MCP gateway (/mcp/<server>) reaches deepgen's gates: each capability's manifest and its
   * tools are read there, live. The key is the proxy's (the master key lists every server).
   */
  gateway?: { baseUrl: string; apiKey: string };
  /**
   * A deepgen checkout, read instead when there is no gateway: the gates' capability folders, without the tools'
   * schemas nor the per-agent access to the gates.
   */
  checkout?: string;
  /** The catalogue; default reads `gateway`, else `checkout`. Tests pass their own. */
  catalogue?: () => Promise<DeepgenCatalogue>;
}

/** deepgen's entry agent: it routes to every other agent but the single-only ones (graph.py `roster`). */
const ENTRY = "orchestrator";
/** graph.py SINGLE_ONLY: agents that only run alone, never in the orchestrator's roster. */
const SINGLE_ONLY = new Set(["assistant", "solo"]);
const MANIFEST = "capability://";
/** A skill's path in a manifest: `<id>/SKILL.md`, as deepgen_capability checks it. */
const SKILL = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/SKILL\.md$/;

const CACHE_MS = 3_000;
/** ponytail: manifests change with a gate's deploy, not between page loads; read again after this. */
const CATALOGUE_MS = 60_000;
/** One gate's whole listing: a gate away is a problem of the catalogue, never a page that hangs. */
const GATE_TIMEOUT_MS = 10_000;

const QUERY = `
  select a.agent_id, a.agent_name, a.litellm_params, a.agent_card_params, a.updated_at, a.updated_by, a.spend,
         o.mcp_servers, o.mcp_tool_permissions
  from "LiteLLM_AgentsTable" a
  left join "LiteLLM_ObjectPermissionTable" o using (object_permission_id)
  order by a.agent_name`;

/**
 * DeepGen's agents, read straight from the database of the LiteLLM proxy that serves them: the instructions,
 * tools, skills and models deepgen seeds into `litellm_params.deepgen`, the MCP servers each is granted, and
 * the orchestrator's roster. Each capability is what its gate serves, whole: tools with their schemas, guidance,
 * skills and texts. Read-only: agents are edited in LiteLLM's UI or reseeded by deepgen, capabilities in the gates.
 */
export class DeepgenAgentSystem implements AgentSystem {
  private readonly id: string;
  private readonly label?: string;
  private readonly location: string;
  private readonly rows: () => Promise<DeepgenAgentRow[]>;
  private readonly readCatalogue: () => Promise<DeepgenCatalogue>;
  private cached?: { at: number; rows: Promise<DeepgenAgentRow[]> };
  private cachedCatalogue?: { at: number; catalogue: Promise<DeepgenCatalogue> };

  constructor(options: DeepgenAgentSystemOptions) {
    this.id = options.id ?? "deepgen";
    this.label = options.label;
    this.location = redactUrl(options.url);
    this.rows = options.rows ?? (() => queryRows(options.url));
    const { gateway, checkout } = options;
    this.readCatalogue =
      options.catalogue ??
      (gateway
        ? () => gatewayCatalogue(gateway)
        : checkout
          ? async () => checkoutCatalogue(checkout)
          : async () => ({ capabilities: new Map(), source: "none", problems: [] }));
  }

  info(): AgentSystemInfo {
    return { id: this.id, label: this.label ?? "DeepGen · LiteLLM DB", kind: "deepgen", location: this.location, editable: false };
  }

  async list(): Promise<AgentListing[]> {
    const [rows, catalogue] = await Promise.all([this.load(), this.catalogue()]);
    return rows.map((row) => {
      const agent = toDescriptor(row, rows, catalogue);
      return { id: agent.id, name: agent.name, description: agent.description, model: agent.model, capabilityCount: agent.capabilities.length, subAgentCount: agent.subAgents.length };
    });
  }

  async describe(id: string): Promise<AgentDescriptor> {
    const [rows, catalogue] = await Promise.all([this.load(), this.catalogue()]);
    const row = rows.find((r) => r.agent_name === id);
    if (!row) throw new AgentNotFoundError(id);
    return toDescriptor(row, rows, catalogue);
  }

  /**
   * One query serves a whole page: the explorer describes every agent at once, and a connection each would
   * flood the port-forward. ponytail: a few seconds' TTL, so an edit in LiteLLM shows on the next load.
   */
  private async load(): Promise<DeepgenAgentRow[]> {
    if (!this.cached || Date.now() - this.cached.at > CACHE_MS) this.cached = { at: Date.now(), rows: this.rows() };
    try {
      return await this.cached.rows;
    } catch (error) {
      this.cached = undefined;
      throw new RuntimeUnavailableError(`LiteLLM's database at ${this.location} is unreachable: ${messageOf(error)}`);
    }
  }

  /** The gates' catalogue, read once a minute: a page describes every agent from the same read. */
  private async catalogue(): Promise<DeepgenCatalogue> {
    if (!this.cachedCatalogue || Date.now() - this.cachedCatalogue.at > CATALOGUE_MS) {
      this.cachedCatalogue = { at: Date.now(), catalogue: this.readCatalogue() };
    }
    try {
      return await this.cachedCatalogue.catalogue;
    } catch (error) {
      this.cachedCatalogue = undefined;
      return { capabilities: new Map(), source: "none", problems: [messageOf(error)] };
    }
  }
}

async function queryRows(url: string): Promise<DeepgenAgentRow[]> {
  // ponytail: one short-lived connection per read; a pooled client if the explorer gets slow.
  const sql = postgres(url, { max: 1, connect_timeout: 5, idle_timeout: 1 });
  try {
    return (await sql.unsafe(QUERY)) as unknown as DeepgenAgentRow[];
  } finally {
    await sql.end({ timeout: 1 });
  }
}

function toDescriptor(row: DeepgenAgentRow, rows: DeepgenAgentRow[], catalogue: DeepgenCatalogue): AgentDescriptor {
  const own = row.litellm_params?.deepgen ?? {};
  const card = row.agent_card_params ?? {};
  const servers = row.mcp_servers ?? [];

  const facts: Setting[] = [];
  if (own.thinking) facts.push({ label: "Thinking", value: own.thinking });
  if (own.models?.length) facts.push({ label: "Models offered", value: own.models.join(", ") });
  if (servers.length) facts.push({ label: "MCP servers granted", value: servers.map((id) => serverName(id, catalogue)).join(", ") });
  if (own.source?.commit) facts.push({ label: "Seeded from", value: `${own.source.tree ?? ""}@${own.source.commit}${own.source.dirty ? " (dirty)" : ""}` });
  if (row.updated_at) facts.push({ label: "Updated", value: `${new Date(row.updated_at).toISOString()}${row.updated_by ? ` by ${row.updated_by}` : ""}` });
  if (row.spend) facts.push({ label: "Spend", value: `$${row.spend.toFixed(4)}` });
  facts.push({ label: "Capabilities read from", value: CATALOGUE_SOURCE[catalogue.source] });

  const subAgents =
    row.agent_name === ENTRY
      ? rows.filter((r) => r.agent_name !== ENTRY && !SINGLE_ONLY.has(r.agent_name)).map((r) => ({ id: r.agent_name, via: "roster (get_specialists_list)" }))
      : [];

  return {
    id: row.agent_name,
    name: row.agent_name,
    description: card.description || undefined,
    // LiteLLM's field first (the UI's Model column), then deepgen's: as catalog.agent_files reads it.
    model: modelName(row.litellm_params?.model, catalogue) ?? own.model,
    instructions: own.instructions || undefined,
    capabilities: (own.tools ?? []).map((name) => capabilityView(name, row, catalogue)),
    skills: (card.skills ?? []).map((skill) => ({ id: skill.id, description: skill.description || skill.name || skill.id })),
    voice: [],
    guardrails: [],
    callbacks: [],
    subAgents,
    facts,
    native: { format: "litellm-agent.json", text: JSON.stringify(row, null, 2) },
  };
}

const CATALOGUE_SOURCE: Record<DeepgenCatalogue["source"], string> = {
  gateway: "the gates, through LiteLLM's MCP gateway",
  checkout: "a deepgen checkout (no tool schemas, no per-agent access)",
  none: "nowhere: set DEEPGEN_LITELLM_URL and DEEPGEN_LITELLM_KEY, or DEEPGEN_DIR",
};

/** The catalogue's name for a server id the agent is granted; the id when no gate is known by it. */
function serverName(id: string, catalogue: DeepgenCatalogue): string {
  for (const capability of catalogue.capabilities.values()) {
    const found = capability.servers.find((server) => server.id === id);
    if (found) return found.name;
  }
  return id;
}

/**
 * One capability the agent names in its `tools`, as its gate serves it. Access per tool, as LiteLLM grants it: the
 * agent must hold one of the gates that serve the capability (object_permission.mcp_servers), and a gate's
 * mcp_tool_permissions, when set, are the only tools it may call there. A tool it may call is on demand until the
 * model loads the capability, but the eager capability's, held from the first request.
 */
function capabilityView(name: string, row: DeepgenAgentRow, catalogue: DeepgenCatalogue): CapabilityView {
  const declared = catalogue.capabilities.get(name);
  if (!declared) {
    const why =
      catalogue.source === "none"
        ? `Capabilities are read from ${CATALOGUE_SOURCE.none}.${catalogue.problems.length ? ` ${catalogue.problems.join("; ")}` : ""}`
        : `No gate serves capability://${name.replaceAll("_", "-")}${catalogue.problems.length ? ` (${catalogue.problems.join("; ")})` : ""}.`;
    return { capability: { id: name, runtime: "deepgen", description: `deepgen capability ${name}`, tools: [] }, tools: [], note: why };
  }

  const live = catalogue.source === "gateway";
  const granted = new Set(row.mcp_servers ?? []);
  const holds = !live || declared.servers.some((server) => granted.has(server.id ?? "") || granted.has(server.name));
  const permitted = declared.servers
    .map((server) => row.mcp_tool_permissions?.[server.id ?? ""] ?? row.mcp_tool_permissions?.[server.name])
    .find((list) => list !== undefined);
  const may = permitted ? new Set(permitted) : undefined;

  const capability: Capability = {
    id: name,
    runtime: "deepgen",
    description: declared.description || `${name}: the core, held from the first request.`,
    tools: declared.tools.map((tool) => ({ ...tool, deferred: !declared.eager, group: name })),
    guidance: declared.guidance || undefined,
    skills: Object.entries(declared.skills).map(([file, text]) => ({ id: file.replace(/\/SKILL\.md$/, ""), text })),
    texts: Object.entries(declared.texts).map(([stem, text]) => ({ name: stem, text })),
  };
  const gates = [...new Set(declared.servers.map((server) => server.name))].join(", ");
  return {
    capability,
    tools: capability.tools.map((tool) => ({
      tool,
      access: !holds || (may && !may.has(tool.name)) ? ("denied" as const) : declared.eager ? ("granted" as const) : ("on-demand" as const),
    })),
    note: holds ? `Served by ${gates}.` : `Served by ${gates}, which this agent is not granted: none of its tools can be called.`,
  };
}

// --- the catalogue, read from the gates -------------------------------------------------------------------------

interface McpServerRow {
  server_id: string;
  server_name?: string | null;
  alias?: string | null;
}

/**
 * Every server of LiteLLM's MCP catalogue, each over one MCP session through the gateway: its capability://
 * manifests, read whole, and its tools. A capability two servers serve (cgate's and its listing slice) is one,
 * with both servers.
 */
export async function gatewayCatalogue(gateway: { baseUrl: string; apiKey: string }): Promise<DeepgenCatalogue> {
  const base = gateway.baseUrl.replace(/\/+$/, "");
  const answer = await fetch(`${base}/v1/mcp/server`, {
    headers: { Authorization: `Bearer ${gateway.apiKey}`, Accept: "application/json" },
    signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
  });
  if (!answer.ok) throw new RuntimeUnavailableError(`LiteLLM answered ${answer.status} listing its MCP servers at ${base}`);
  const servers = (await answer.json()) as McpServerRow[];

  const capabilities = new Map<string, DeepgenCapability>();
  const problems: string[] = [];
  const reads = await Promise.all(
    servers.map(async (server) => {
      const name = server.server_name || server.alias || server.server_id;
      try {
        return { server, name, listing: await readServer(base, gateway.apiKey, name) };
      } catch (error) {
        return { server, name, error: messageOf(error) };
      }
    }),
  );
  for (const read of reads) {
    if (read.error !== undefined || !read.listing) {
      problems.push(`${read.name}: ${read.error}`);
      continue;
    }
    problems.push(...read.listing.problems.map((problem) => `${read.name}: ${problem}`));
    const tools = new Map(read.listing.tools.map((tool) => [tool.name, tool]));
    for (const manifest of read.listing.manifests) {
      const held = capabilities.get(manifest.name);
      if (held) {
        held.servers.push({ id: read.server.server_id, name: read.name });
        continue;
      }
      capabilities.set(manifest.name, {
        ...manifest,
        servers: [{ id: read.server.server_id, name: read.name }],
        tools: manifest.tools.map((tool) => tools.get(tool) ?? { name: tool }),
      });
    }
  }
  return { capabilities, source: "gateway", problems, providers: await modelProviders(base, gateway.apiKey).catch(() => new Map()) };
}

function modelName(model: string | undefined, catalogue: DeepgenCatalogue): string | undefined {
  if (!model || model.includes(":")) return model;
  const provider = catalogue.providers?.get(model);
  if (!provider) return model;
  const route = provider !== "openrouter" && model.startsWith(`${provider}/`) ? model.slice(provider.length + 1) : model;
  return `${provider}:${route}`;
}

async function modelProviders(base: string, key: string): Promise<Map<string, string>> {
  const answer = await fetch(`${base}/model/info`, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
  });
  if (!answer.ok) return new Map();
  const body = (await answer.json()) as {
    data?: { model_name?: string; litellm_params?: { model?: string }; model_info?: { deepgen_provider?: string } }[];
  };
  return new Map(
    (body.data ?? [])
      .filter((row) => row.model_name)
      .map((row) => {
        const deployment = row.litellm_params?.model ?? "";
        const said = row.model_info?.deepgen_provider;
        return [row.model_name as string, said || (deployment.includes("/") ? deployment.split("/", 1)[0] : "openrouter")];
      }),
  );
}

type Manifest = Omit<DeepgenCapability, "servers" | "tools"> & { tools: string[] };

/** One server: its manifests and its tools (names without the gateway's `<server>-` prefix). */
async function readServer(base: string, key: string, name: string): Promise<{ manifests: Manifest[]; tools: DeepgenTool[]; problems: string[] }> {
  const client = new Client({ name: "ultimate-agent-builder-deepgen", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp/${encodeURIComponent(name)}`), {
    requestInit: { headers: { "x-litellm-api-key": `Bearer ${key}` } },
  });
  const options = { timeout: GATE_TIMEOUT_MS };
  await client.connect(transport, options);
  try {
    const manifests: Manifest[] = [];
    const problems: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listResources(cursor ? { cursor } : undefined, options);
      for (const resource of page.resources.filter((r) => r.uri.startsWith(MANIFEST))) {
        try {
          const read = await client.readResource({ uri: resource.uri }, options);
          const content = read.contents.find((c) => "text" in c);
          manifests.push(parseManifest(resource.uri, content && "text" in content ? String(content.text) : ""));
        } catch (error) {
          problems.push(`${resource.uri}: ${messageOf(error)}`);
        }
      }
      cursor = page.nextCursor;
    } while (cursor);

    const tools: DeepgenTool[] = [];
    cursor = undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, options);
      for (const tool of page.tools) {
        tools.push({
          name: tool.name.startsWith(`${name}-`) ? tool.name.slice(name.length + 1) : tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema as JsonSchemaObject,
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
    return { manifests, tools, problems };
  } finally {
    await client.close().catch(() => undefined);
  }
}

/**
 * capability://<slug> as a gate serves it (deepgen_capability.Manifest.to_json), checked as deepgen checks it: the
 * manifest is for its own URI, a description (on demand) or eager and never both, text where text is due.
 */
export function parseManifest(uri: string, text: string): Manifest {
  const data = JSON.parse(text) as Record<string, unknown>;
  if (`${MANIFEST}${String(data.slug)}` !== uri) throw new Error(`the manifest is for ${JSON.stringify(data.slug)}`);
  const description = typeof data.description === "string" ? data.description : "";
  const eager = data.eager === true;
  if (Boolean(description) === eager) throw new Error("a description (on demand) or eager, one of the two");
  if (!Array.isArray(data.tools) || !data.tools.every((t) => typeof t === "string")) throw new Error("tools is not a list of names");
  const skills = textTable(data.skills, "skills");
  const bad = Object.keys(skills).filter((key) => !SKILL.test(key));
  if (bad.length) throw new Error(`skills must be <id>/SKILL.md, not ${bad.join(", ")}`);
  return {
    name: String(data.slug).replaceAll("-", "_"),
    description,
    eager,
    tools: data.tools as string[],
    guidance: typeof data.guidance === "string" ? data.guidance : "",
    skills,
    texts: textTable(data.texts, "texts"),
  };
}

function textTable(value: unknown, what: string): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} is not a table`);
  const entries = Object.entries(value);
  if (!entries.every(([, text]) => typeof text === "string")) throw new Error(`${what} holds something that is not text`);
  return Object.fromEntries(entries) as Record<string, string>;
}

// --- the catalogue, read from a checkout ------------------------------------------------------------------------

/**
 * services/<gate>/src/<gate>/capabilities/<name>/ in a deepgen checkout, as the gate builds its manifest from it
 * (deepgen_capability.load): capability.toml, guidance.md, skills/<id>/SKILL.md, the other *.md as texts.
 */
export function checkoutCatalogue(dir: string): DeepgenCatalogue {
  const capabilities = new Map<string, DeepgenCapability>();
  const services = path.join(dir, "services");
  if (!existsSync(services)) return { capabilities, source: "checkout", problems: [`${dir} is not a deepgen checkout`] };
  for (const service of subdirs(services)) {
    for (const pkg of subdirs(path.join(services, service, "src"))) {
      const root = path.join(services, service, "src", pkg, "capabilities");
      for (const name of subdirs(root)) {
        const folder = path.join(root, name);
        const spec = path.join(folder, "capability.toml");
        if (!existsSync(spec)) continue;
        const data = parseFlatToml(readFileSync(spec, "utf8"));
        const guidance = path.join(folder, "guidance.md");
        capabilities.set(name, {
          name,
          servers: [{ name: String(data.gate ?? service) }],
          description: String(data.description ?? ""),
          eager: data.eager === true,
          tools: (Array.isArray(data.tools) ? data.tools : []).map((tool) => ({ name: tool })),
          guidance: existsSync(guidance) ? read(guidance) : "",
          skills: Object.fromEntries(
            subdirs(path.join(folder, "skills"))
              .filter((id) => existsSync(path.join(folder, "skills", id, "SKILL.md")))
              .map((id) => [`${id}/SKILL.md`, read(path.join(folder, "skills", id, "SKILL.md"))]),
          ),
          texts: Object.fromEntries(
            readdirSync(folder)
              .filter((file) => file.endsWith(".md") && file !== "guidance.md")
              .sort()
              .map((file) => [file.slice(0, -3), read(path.join(folder, file))]),
          ),
        });
      }
    }
  }
  return { capabilities, source: "checkout", problems: [] };
}

function subdirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_") && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
}

/** As the agent reads a model-facing file. */
function read(file: string): string {
  return readFileSync(file, "utf8").replace(/^\n+|\n+$/g, "");
}

/**
 * The flat TOML capability.toml uses: `key = "string"`, `key = ["a", "b"]`, `key = true`, `# comments`.
 * ponytail: no tables or multi-line values; a TOML dependency if capability.toml ever grows them.
 */
export function parseFlatToml(text: string): Record<string, string | boolean | string[]> {
  const out: Record<string, string | boolean | string[]> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*([A-Za-z_][\w-]*)\s*=\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    const [, key, raw] = match;
    if (raw.startsWith("[")) out[key] = [...raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
    else if (raw.startsWith('"')) out[key] = JSON.parse(raw.replace(/\s+#.*$/, "")) as string;
    else if (/^(true|false)\b/.test(raw)) out[key] = raw.startsWith("true");
  }
  return out;
}

/** The URL without its password, for display. */
function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return url.replace(/:[^:@/]+@/, ":***@");
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
