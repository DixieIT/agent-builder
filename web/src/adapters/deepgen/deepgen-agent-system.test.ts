import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { agentSystemContract } from "@/core/systems/agent-system.contract";
import {
  checkoutCatalogue,
  DeepgenAgentSystem,
  gatewayCatalogue,
  parseFlatToml,
  parseManifest,
  type DeepgenAgentRow,
  type DeepgenCatalogue,
} from "./deepgen-agent-system";

/** Rows shaped like LiteLLM_AgentsTable ⋈ LiteLLM_ObjectPermissionTable on a seeded deepgen cluster. */
const row = (name: string, deepgen: Record<string, unknown>, servers: string[] = [], permissions: Record<string, string[]> | null = null): DeepgenAgentRow => ({
  agent_id: `id-${name}`,
  agent_name: name,
  litellm_params: { model: "deepseek/deepseek-v4.1-flash", deepgen },
  agent_card_params: { description: `The ${name} agent`, skills: name === "law" ? [{ id: "eurlex", name: "EUR-Lex", description: "Reads EU law" }] : [] },
  mcp_servers: servers,
  mcp_tool_permissions: permissions,
  updated_at: "2026-11-16T11:25:30Z",
  updated_by: "seed",
  spend: 0,
});

/** Server ids as LiteLLM's MCP catalogue gives them. */
const IGATE = "id-igate";
const CGATE = "id-cgate";
const ZGATE = "id-zgate";

const ROWS = [
  row("orchestrator", { instructions: "You plan how DeepGen answers.", tools: [], thinking: "off" }),
  row("law", { instructions: "You answer on EU law.", tools: ["web_research", "eu_legislation"], thinking: "low" }, [IGATE, CGATE]),
  row("reporter", { instructions: "You write the report.", tools: ["web_research"] }, [CGATE]),
  row("assistant", { instructions: "You answer alone.", tools: ["python_sandbox", "web_research"] }, [ZGATE, IGATE], { [IGATE]: ["search_web"] }),
];

/** The manifests deepgen's gates serve (deepgen_capability.Manifest.to_json). */
const MANIFESTS = {
  igate: {
    "web-research": {
      slug: "web-research", description: "Search the public web and read web pages.", eager: false,
      tools: ["search_web", "read_web_page"], guidance: "Cite every page you read.",
      skills: { "sources/SKILL.md": "# Sources\nPrefer primary sources." }, texts: {},
    },
  },
  cgate: {
    "eu-legislation": {
      slug: "eu-legislation", description: "Read an EU legal act by its CELEX id.", eager: false,
      tools: ["read_eu_legal_act"], guidance: "", skills: {}, texts: {},
    },
  },
  eu_legislation: {
    "eu-legislation": {
      slug: "eu-legislation", description: "Read an EU legal act by its CELEX id.", eager: false,
      tools: ["read_eu_legal_act"], guidance: "", skills: {}, texts: {},
    },
  },
  zgate: {
    "python-sandbox": {
      slug: "python-sandbox", description: "", eager: true, tools: ["code_run"], guidance: "",
      skills: {}, texts: { execute_python: "Run Python in the session." },
    },
    broken: { slug: "not-broken", description: "x", eager: false, tools: [], guidance: "", skills: {}, texts: {} },
  },
} as Record<string, Record<string, unknown>>;

const TOOLS: Record<string, { name: string; description: string; inputSchema: Record<string, unknown> }[]> = {
  igate: [
    { name: "igate-search_web", description: "Search the web.", inputSchema: { type: "object", properties: { query: { type: "string", description: "What to look for" } }, required: ["query"] } },
    { name: "igate-read_web_page", description: "Read one page.", inputSchema: { type: "object", properties: { url: { type: "string" } } } },
  ],
  cgate: [{ name: "cgate-read_eu_legal_act", description: "Read an act.", inputSchema: { type: "object", properties: { celex: { type: "string" } } } }],
  eu_legislation: [{ name: "eu_legislation-read_eu_legal_act", description: "Read an act.", inputSchema: { type: "object", properties: { celex: { type: "string" } } } }],
  zgate: [{ name: "code_run", description: "Run code.", inputSchema: { type: "object", properties: { code: { type: "string" } } } }],
};

const KEY = "sk-master-test";

/** LiteLLM as far as the adapter uses it: /v1/mcp/server, and its MCP gateway /mcp/<server> behind the key. */
function gate(name: string): Server {
  const server = new Server({ name, version: "1" }, { capabilities: { resources: {}, tools: {} } });
  const manifests = MANIFESTS[name] ?? {};
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [...Object.keys(manifests).map((slug) => ({ uri: `capability://${slug}`, name: slug })), { uri: "file://notes", name: "notes" }],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const slug = request.params.uri.replace("capability://", "");
    return { contents: [{ uri: request.params.uri, mimeType: "application/json", text: JSON.stringify(manifests[slug]) }] };
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS[name] ?? [] }));
  return server;
}

let litellm: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  litellm = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/model/info") {
        return Response.json({
          data: [
            {
              model_name: "ibm/deepseek/deepseek-v4.1-flash",
              litellm_params: { model: "openai/deepseek/deepseek-v4.1-flash" },
              model_info: { deepgen_provider: "ibm" },
            },
          ],
        });
      }
      if (url.pathname === "/v1/mcp/server") {
        if (request.headers.get("authorization") !== `Bearer ${KEY}`) return new Response("no", { status: 401 });
        return Response.json([
          { server_id: IGATE, server_name: "igate" },
          { server_id: CGATE, server_name: "cgate" },
          { server_id: "id-eu", server_name: "eu_legislation" },
          { server_id: ZGATE, server_name: "zgate" },
          { server_id: "id-down", server_name: "down" },
        ]);
      }
      const name = url.pathname.match(/^\/mcp\/([^/]+)/)?.[1];
      if (!name || request.headers.get("x-litellm-api-key") !== `Bearer ${KEY}`) return new Response("no", { status: 401 });
      if (name === "down") return new Response("bad gateway", { status: 502 });
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await gate(name).connect(transport);
      return transport.handleRequest(request);
    },
  });
});
afterAll(() => litellm.stop(true));

const gateway = () => ({ baseUrl: `http://127.0.0.1:${litellm.port}`, apiKey: KEY });
const system = (catalogue?: () => Promise<DeepgenCatalogue>) =>
  new DeepgenAgentSystem({
    url: "postgresql://litellm:secret@127.0.0.1:55432/litellm",
    rows: async () => ROWS,
    ...(catalogue ? { catalogue } : { gateway: gateway() }),
  });

agentSystemContract("deepgen", async () => ({ system: system() }));

describe("DeepgenAgentSystem, its capabilities read from the gates", () => {
  test("a capability is what its gate serves, whole: tools with their schemas, guidance, skills, texts", async () => {
    const [web, eu] = (await system().describe("law")).capabilities;
    expect(web.capability.id).toBe("web_research");
    expect(web.capability.description).toBe("Search the public web and read web pages.");
    expect(web.capability.guidance).toBe("Cite every page you read.");
    expect(web.capability.skills).toEqual([{ id: "sources", text: "# Sources\nPrefer primary sources." }]);
    const search = web.tools.find((t) => t.tool.name === "search_web")!;
    expect(search.tool.inputSchema?.required).toEqual(["query"]);
    expect(search.access).toBe("on-demand");
    expect(web.note).toBe("Served by igate.");
    // cgate's capability, served by the gate and by its listing slice: one capability, both servers.
    expect(eu.note).toBe("Served by cgate, eu_legislation.");
    expect(eu.tools.map((t) => [t.tool.name, t.access])).toEqual([["read_eu_legal_act", "on-demand"]]);
  });

  test("the eager capability is held from the first request and brings its texts", async () => {
    const [sandbox] = (await system().describe("assistant")).capabilities;
    expect(sandbox.tools.map((t) => t.access)).toEqual(["granted"]);
    expect(sandbox.capability.texts).toEqual([{ name: "execute_python", text: "Run Python in the session." }]);
  });

  test("access is LiteLLM's: a gate the agent is not granted denies all, mcp_tool_permissions narrows", async () => {
    const [web] = (await system().describe("reporter")).capabilities;
    expect(web.tools.every((t) => t.access === "denied")).toBe(true);
    expect(web.note).toContain("not granted");
    const [, narrowed] = (await system().describe("assistant")).capabilities;
    expect(Object.fromEntries(narrowed.tools.map((t) => [t.tool.name, t.access]))).toEqual({ search_web: "on-demand", read_web_page: "denied" });
  });

  test("a gate away, or a manifest that is not its URI's, is a problem; the rest is read", async () => {
    const catalogue = await gatewayCatalogue(gateway());
    expect([...catalogue.capabilities.keys()].sort()).toEqual(["eu_legislation", "python_sandbox", "web_research"]);
    expect(catalogue.problems.some((p) => p.startsWith("down:"))).toBe(true);
    expect(catalogue.problems.some((p) => p.includes("capability://broken"))).toBe(true);
  });

  test("an agent's model shows with the provider LiteLLM serves it through", async () => {
    const viaIbm = new DeepgenAgentSystem({
      url: "postgresql://litellm:secret@127.0.0.1:55432/litellm",
      rows: async () => ROWS.map((r) => (r.agent_name === "law" ? { ...r, litellm_params: { ...r.litellm_params, model: "ibm/deepseek/deepseek-v4.1-flash" } } : r)),
      gateway: gateway(),
    });
    expect((await viaIbm.describe("law")).model).toBe("ibm:deepseek/deepseek-v4.1-flash");
  });

  test("the granted servers show by name", async () => {
    expect((await system().describe("law")).facts).toContainEqual({ label: "MCP servers granted", value: "igate, cgate" });
  });

  test("the orchestrator's roster is every agent but itself and the single-only ones", async () => {
    expect((await system().describe("orchestrator")).subAgents.map((s) => s.id)).toEqual(["law", "reporter"]);
  });

  test("never shows the database password", () => {
    expect(system().info().location).not.toContain("secret");
  });
});

describe("a manifest is checked as deepgen checks it", () => {
  const good = { slug: "x", description: "", eager: true, tools: ["t"], guidance: "", skills: { "a/SKILL.md": "s" }, texts: {} };
  test("it is read", () => {
    expect(parseManifest("capability://x", JSON.stringify(good)).skills).toEqual({ "a/SKILL.md": "s" });
  });
  for (const [why, bad] of [
    ["another capability's", { ...good, slug: "y" }],
    ["both description and eager", { ...good, description: "d" }],
    ["a skill that climbs out", { ...good, skills: { "../../x/SKILL.md": "s" } }],
    ["tools that are not names", { ...good, tools: [1] }],
    ["texts that are not text", { ...good, texts: { a: 1 } }],
  ] as const) {
    test(`refused: ${why}`, () => {
      expect(() => parseManifest("capability://x", JSON.stringify(bad))).toThrow();
    });
  }
});

describe("without a gateway, a deepgen checkout", () => {
  const CHECKOUT = mkdtempSync(path.join(os.tmpdir(), "deepgen-checkout-"));
  const capability = (gate: string, name: string, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(CHECKOUT, "services", gate, "src", gate, "capabilities", name, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
  };
  capability("zgate", "python_sandbox", { "capability.toml": '# the core\ngate = "zgate"\ntools = ["code_run"]\neager = true\n', "cpython.md": "\nCPython.\n" });
  capability("igate", "web_research", {
    "capability.toml": 'gate = "igate"\ntools = ["search_web"]\ndescription = "Search the public web."\n',
    "guidance.md": "Cite.\n",
    "skills/sources/SKILL.md": "# Sources\n",
  });
  afterAll(() => rmSync(CHECKOUT, { recursive: true, force: true }));

  test("reads the gates' capability folders as the gates build their manifests", () => {
    const { capabilities, source } = checkoutCatalogue(CHECKOUT);
    expect(source).toBe("checkout");
    expect(capabilities.get("web_research")).toMatchObject({ guidance: "Cite.", skills: { "sources/SKILL.md": "# Sources" }, servers: [{ name: "igate" }] });
    expect(capabilities.get("python_sandbox")).toMatchObject({ eager: true, texts: { cpython: "CPython." } });
  });

  test("parses the flat TOML deepgen writes", () => {
    expect(parseFlatToml('# c\ngate = "cgate" # trailing\ntools = ["a", "b"]\neager = true\n')).toEqual({ gate: "cgate", tools: ["a", "b"], eager: true });
  });

  // The real one, when there is a checkout beside: every gate's capability, as deepgen defines it.
  const REAL = process.env.DEEPGEN_DIR ?? path.join(os.homedir(), "projects/deepgen/deepgen-prod");
  test.skipIf(!existsSync(path.join(REAL, "services")))("reads a real deepgen checkout", () => {
    const { capabilities } = checkoutCatalogue(REAL);
    expect(capabilities.get("python_sandbox")?.eager).toBe(true);
    expect(capabilities.get("web_research")?.servers).toEqual([{ name: "igate" }]);
    expect([...capabilities.values()].filter((c) => c.eager).map((c) => c.name)).toEqual(["python_sandbox"]);
  });
});

// Against a live cluster: DEEPGEN_DB_URL=postgresql://litellm:<pw>@127.0.0.1:55432/litellm
// DEEPGEN_LITELLM_URL=http://127.0.0.1:14000 DEEPGEN_LITELLM_KEY=<master key> bun test src/adapters/deepgen
if (process.env.DEEPGEN_DB_URL) {
  const live = process.env.DEEPGEN_LITELLM_URL && process.env.DEEPGEN_LITELLM_KEY
    ? { gateway: { baseUrl: process.env.DEEPGEN_LITELLM_URL, apiKey: process.env.DEEPGEN_LITELLM_KEY } }
    : {};
  agentSystemContract("deepgen (live)", async () => ({ system: new DeepgenAgentSystem({ url: process.env.DEEPGEN_DB_URL!, ...live }) }));
}
