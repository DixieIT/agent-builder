import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { slugifyAgentId } from "@/core/agents/agent-id";
import type { GooseAgentSpec } from "@/core/agents/agent-spec";
import type { ProjectExport, ProjectExportReader } from "@/core/projects/project-export.port";
import { appRoot, cesBlock, cesInstructions, readExport, type CesAgent, type Export } from "./ces-agent-system";

/**
 * Converts a CX Agent Studio export into a builder project: each agent becomes a Goose AgentSpec (instructions,
 * temperature, child agents as sub-recipes) whose `x-ces` block keeps its tools, callbacks and (root agent) the
 * app guardrails with their code. What Goose can't run of it is listed as warnings.
 */
export class CesProjectReader implements ProjectExportReader {
  async read(location: string): Promise<ProjectExport> {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "ces-import-"));
    try {
      return convert(readExport(appRoot(path.resolve(location), tmp)));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

function convert(exp: Export): ProjectExport {
  const root = exp.app.rootAgent ? exp.agents.get(exp.app.rootAgent)?.raw : undefined;
  return {
    project: {
      name: exp.app.displayName,
      description: (root?.description ?? "Imported from CX Agent Studio.").slice(0, 500),
      systems: [],
    },
    content: { agents: [...exp.agents.values()].map(({ raw }) => toAgent(raw, exp)), items: [] },
  };
}

function toAgent(raw: CesAgent, exp: Export): { id: string; spec: GooseAgentSpec; warnings: string[] } {
  const model = raw.modelSettings?.model ?? exp.app.modelSettings?.model;
  const temperature = raw.modelSettings?.temperature ?? exp.app.modelSettings?.temperature;
  const block = cesBlock(raw, exp);
  const warnings: string[] = [];
  if (model) warnings.push(`model "${model}" is CES-only, set to google:${model}: pick a model Goose can run.`);
  if (block.tools.length || block.callbacks.length || block.guardrails.length) {
    warnings.push(`${block.tools.length} tools, ${block.callbacks.length} callbacks, ${block.guardrails.length} guardrails kept in x-ces: Goose doesn't run them yet.`);
  }

  const spec: GooseAgentSpec = {
    runtime: "goose",
    name: raw.displayName,
    description: raw.description ?? "",
    model: model ? `google:${model}` : undefined,
    instructions: cesInstructions(raw, exp),
    model_settings: temperature !== undefined ? { temperature } : undefined,
    capabilities: [],
    sub_recipes: raw.childAgents?.length
      ? raw.childAgents.filter((child) => exp.agents.has(child)).map((child) => ({ name: child, path: `${slugifyAgentId(child)}.yaml` }))
      : undefined,
    "x-ces": block,
  };
  return { id: slugifyAgentId(raw.displayName), spec, warnings };
}
