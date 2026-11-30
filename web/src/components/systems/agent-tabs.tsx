import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Fragment } from "react";
import { Hint } from "@/components/agents/editor/fields";
import { ToolInspector } from "@/components/agents/tool-inspector";
import { CodeViewer } from "@/components/code-viewer";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Capability, CapabilityTool } from "@/core/capabilities/capability";
import type { ToolAccess } from "@/core/capabilities/lele-access";
import type { McpServerArgs } from "@/core/agents/agent-spec";
import { agentSections, type AgentDescriptor, type CapabilityView } from "@/core/systems/agent-system";
import type { JsonSchemaProperty } from "@/core/tools/tool-inspector.port";
import { cn } from "@/lib/utils";

/**
 * An agent's sections as tabs (instructions, voice, tools, guardrails, callbacks, sub-agents, skills, source):
 * the same view on the agent page and in the graph's dialog. No "use client": it renders on either side.
 */
export function AgentTabs({
  descriptor,
  systemLabel,
  names,
  tab,
  subAgentHref,
  onOpenAgent,
}: {
  descriptor: AgentDescriptor;
  systemLabel: string;
  /** Agent names by id in the same system, for sub-agent rows. */
  names: Map<string, string>;
  /** Tab to open first (a section key, "skills" or "source"); default "instructions". */
  tab?: string;
  /** Sub-agent rows link here... */
  subAgentHref?: (agentId: string) => string;
  /** ...or call this instead (e.g. to switch the dialog to that agent). */
  onOpenAgent?: (agentId: string) => void;
}) {
  const skills = descriptor.skills ?? [];
  const sections = agentSections(descriptor);

  return (
      <Tabs defaultValue={tab ?? "instructions"} className="gap-0">
        <div className="border-b px-5 py-2">
          <TabsList className="flex-wrap">
            {sections.map((section) => (
              <TabsTrigger key={section.key} value={section.key} className={cn(section.empty && "text-muted-foreground")}>
                {section.label}
                {section.count !== undefined ? (
                  <Badge variant="secondary" className="ml-1 rounded-full px-1.5 text-[10px] tabular-nums">
                    {section.count}
                  </Badge>
                ) : null}
              </TabsTrigger>
            ))}
            {skills.length ? (
              <TabsTrigger value="skills">
                Skills
                <Badge variant="secondary" className="ml-1 rounded-full px-1.5 text-[10px] tabular-nums">
                  {skills.length}
                </Badge>
              </TabsTrigger>
            ) : null}
            <TabsTrigger value="source">Source</TabsTrigger>
          </TabsList>
        </div>

        <div className="p-5">
          <TabsContent value="instructions">
            {descriptor.instructions ? (
              <CodeViewer code={descriptor.instructions} language="instructions" maxHeight={720} />
            ) : (
              <p className="text-sm text-muted-foreground">No instructions.</p>
            )}
          </TabsContent>

          <TabsContent value="voice">
            {descriptor.voice.length === 0 ? (
              <p className="text-sm text-muted-foreground">No voice settings: {systemLabel} runs this agent as text only.</p>
            ) : (
              <dl className="grid grid-cols-[auto_1fr] divide-y rounded-2xl border bg-background/50 text-sm">
                {descriptor.voice.map((setting) => (
                  <Fragment key={setting.label}>
                    <dt className="px-4 py-2 text-muted-foreground">{setting.label}</dt>
                    <dd className="px-4 py-2 font-mono break-all">{setting.value}</dd>
                  </Fragment>
                ))}
              </dl>
            )}
          </TabsContent>

          <TabsContent value="capabilities" className="flex flex-col gap-3">
            {descriptor.capabilities.length === 0 ? (
              <p className="text-sm text-muted-foreground">This agent has no tools.</p>
            ) : (
              descriptor.capabilities.map((view) => <CapabilitySection key={view.capability.id} view={view} />)
            )}
          </TabsContent>

          <TabsContent value="guardrails">
            {descriptor.guardrails.length === 0 ? (
              <p className="text-sm text-muted-foreground">No guardrails.</p>
            ) : (
              <ul className="divide-y rounded-2xl border bg-background/50">
                {descriptor.guardrails.map((guardrail) => (
                  <SourceRow key={guardrail.name} title={guardrail.name} summary={guardrail.description} source={guardrail.definition} language="json" />
                ))}
              </ul>
            )}
          </TabsContent>

          <TabsContent value="callbacks">
            {descriptor.callbacks.length === 0 ? (
              <p className="text-sm text-muted-foreground">No callbacks.</p>
            ) : (
              <ul className="divide-y rounded-2xl border bg-background/50">
                {descriptor.callbacks.map((callback, index) => (
                  <SourceRow key={index} title={callback.hook} summary={callback.description} source={callback.code} language="python" />
                ))}
              </ul>
            )}
          </TabsContent>

          {skills.length ? (
            <TabsContent value="skills">
              <ul className="divide-y rounded-2xl border bg-background/50">
                {skills.map((skill) => (
                  <li key={skill.id} className="flex min-w-0 items-baseline gap-3 px-4 py-2">
                    <span className="shrink-0 font-mono text-sm">{skill.id}</span>
                    <span className="min-w-0 truncate text-sm text-muted-foreground">{skill.description}</span>
                  </li>
                ))}
              </ul>
            </TabsContent>
          ) : null}

          <TabsContent value="sub-agents">
            {descriptor.subAgents.length === 0 ? (
              <p className="text-sm text-muted-foreground">No sub-agents.</p>
            ) : (
              <ul className="divide-y rounded-2xl border bg-background/50">
                {descriptor.subAgents.map((link) => {
                  const name = names.get(link.id);
                  const content = (
                    <>
                      <span className="font-medium">{name ?? link.id}</span>
                      {name ? <span className="font-mono text-xs text-muted-foreground">{link.id}</span> : null}
                      <ChevronRight className="ml-auto size-4 text-muted-foreground" />
                    </>
                  );
                  return (
                    <li key={link.id}>
                      <Tooltip>
                        {name && onOpenAgent ? (
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                onClick={() => onOpenAgent(link.id)}
                                className="flex w-full items-center gap-2 px-4 py-2.5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-2"
                              />
                            }
                          >
                            {content}
                          </TooltipTrigger>
                        ) : name && subAgentHref ? (
                          <TooltipTrigger
                            render={
                              <Link
                                href={subAgentHref(link.id)}
                                className="flex items-center gap-2 px-4 py-2.5 transition-colors hover:bg-accent/40 focus-visible:outline-2"
                              />
                            }
                          >
                            {content}
                          </TooltipTrigger>
                        ) : (
                          <TooltipTrigger render={<div className="flex items-center gap-2 px-4 py-2.5 text-muted-foreground" />}>{content}</TooltipTrigger>
                        )}
                        <TooltipContent>via {link.via}</TooltipContent>
                      </Tooltip>
                    </li>
                  );
                })}
              </ul>
            )}
          </TabsContent>

          <TabsContent value="source">
            {descriptor.native ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <span className="font-mono">{descriptor.native.format}</span>
                  <Hint label="Where this agent is stored">Stored as {descriptor.native.format} by {systemLabel}.</Hint>
                </div>
                <CodeViewer code={descriptor.native.text} language={languageOf(descriptor.native.format)} maxHeight={720} />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">This system doesn&apos;t keep a source view for agents.</p>
            )}
          </TabsContent>
        </div>
      </Tabs>
  );
}

const ACCESS: Record<ToolAccess | "unknown", { label: string; dot: string }> = {
  granted: { label: "Granted: in the agent's tool list", dot: "bg-chart-1" },
  "on-demand": { label: "On demand: available once the agent loads it", dot: "bg-chart-3" },
  denied: { label: "Denied: not granted to this agent", dot: "bg-muted-foreground/40" },
  unknown: { label: "Unknown until the tool server is inspected", dot: "border border-muted-foreground" },
};

function CapabilitySection({ view }: { view: CapabilityView }) {
  const { capability, tools, note, inspectable } = view;
  const reachable = tools.filter((t) => t.access === "granted" || t.access === "on-demand").length;
  const server = inspectable as McpServerArgs | undefined;

  return (
    <section aria-label={capability.id} className="rounded-2xl border bg-background/50">
      <header className="flex items-center gap-2 border-b px-4 py-2.5">
        <span className="font-mono text-sm font-semibold">{capability.id}</span>
        {capability.description ? <Hint>{capability.description}</Hint> : null}
        {tools.length ? (
          <Tooltip>
            <TooltipTrigger render={<span className="ml-auto text-xs tabular-nums text-muted-foreground" />}>
              {reachable}/{tools.length}
            </TooltipTrigger>
            <TooltipContent>Tools this agent can call, out of the tools the capability offers</TooltipContent>
          </Tooltip>
        ) : null}
      </header>

      <CapabilityTexts capability={capability} />

      {tools.length === 0 ? (
        <div className="flex flex-col gap-3 p-4">
          {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
          {server ? <ToolInspector readOnly server={server} allowedTools={server.args.allowed_tools} /> : null}
        </div>
      ) : (
        <ul className="divide-y">
          {tools.map(({ tool, access }) => (
            <ToolRow key={tool.name} tool={tool} access={access} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * What the capability itself tells an agent that holds it, beside its tools: its guidance, the skills and texts it
 * brings. Each closed until asked, as they can run to pages.
 */
function CapabilityTexts({ capability }: { capability: Capability }) {
  const entries = [
    ...(capability.guidance ? [{ key: "guidance", label: "Guidance", hint: "Told to every agent that holds it", text: capability.guidance }] : []),
    ...(capability.skills ?? []).map((skill) => ({ key: `skill:${skill.id}`, label: `Skill · ${skill.id}`, hint: "SKILL.md", text: skill.text })),
    ...(capability.texts ?? []).map((text) => ({ key: `text:${text.name}`, label: `Text · ${text.name}`, hint: "Model-facing text", text: text.text })),
  ];
  if (entries.length === 0) return null;
  return (
    <ul className="divide-y border-b">
      {entries.map((entry) => (
        <li key={entry.key}>
          <Collapsible>
            <CollapsibleTrigger render={<button type="button" className="group flex w-full min-w-0 items-center gap-2 px-4 py-2 text-left" />}>
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />
              <span className="text-sm font-medium">{entry.label}</span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">{entry.hint}</span>
            </CollapsibleTrigger>
            <CollapsibleContent className="px-4 pb-3 pl-10">
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{entry.text}</p>
            </CollapsibleContent>
          </Collapsible>
        </li>
      ))}
    </ul>
  );
}

function ToolRow({ tool, access }: { tool: CapabilityTool; access: ToolAccess | "unknown" }) {
  const properties = Object.entries(tool.inputSchema?.properties ?? {});
  const required = new Set(tool.inputSchema?.required ?? []);
  const status = ACCESS[access];

  return (
    <li>
      <Collapsible>
        <div className="flex items-center gap-2 px-4 py-2">
          <CollapsibleTrigger render={<button type="button" className="group flex min-w-0 flex-1 items-center gap-2 text-left" />}>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />
            <span className={cn("font-mono text-sm", access === "denied" && "text-muted-foreground")}>{tool.name}</span>
            <span className="min-w-0 truncate text-xs text-muted-foreground">{tool.description?.split("\n")[0]}</span>
          </CollapsibleTrigger>
          <Tooltip>
            <TooltipTrigger render={<span role="img" aria-label={status.label} className="inline-flex shrink-0" />}>
              <span className={cn("size-2 rounded-full", status.dot)} />
            </TooltipTrigger>
            <TooltipContent>{status.label}</TooltipContent>
          </Tooltip>
        </div>
        <CollapsibleContent className="space-y-3 px-4 pb-3 pl-10">
          {tool.description ? <p className="whitespace-pre-wrap text-sm text-muted-foreground">{tool.description}</p> : null}
          {properties.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-3 font-medium">Argument</th>
                    <th className="py-1 pr-3 font-medium">Type</th>
                    <th className="py-1 font-medium">Description</th>
                  </tr>
                </thead>
                <tbody>
                  {properties.map(([name, prop]) => (
                    <tr key={name} className="border-t align-top">
                      <td className="py-1 pr-3 font-mono">
                        {name}
                        {required.has(name) ? <span className="text-destructive">*</span> : null}
                      </td>
                      <td className="py-1 pr-3 font-mono text-muted-foreground">{typeOf(prop)}</td>
                      <td className="py-1 whitespace-normal text-muted-foreground">{prop.description ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No arguments.</p>
          )}
          {tool.code ? <CodeViewer code={tool.code} language="python" /> : null}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function languageOf(format: string): string {
  if (/\.json$/i.test(format)) return "json";
  if (/\.ya?ml$/i.test(format)) return "yaml";
  if (/\.md$/i.test(format)) return "markdown";
  return "plaintext";
}

/** A named item (callback, guardrail) that expands to its source. */
function SourceRow({ title, summary, source, language }: { title: string; summary?: string; source?: string; language: string }) {
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger render={<button type="button" className="group flex w-full min-w-0 items-center gap-2 px-4 py-2 text-left" />}>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />
          <span className="shrink-0 font-mono text-sm">{title}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{summary}</span>
        </CollapsibleTrigger>
        <CollapsibleContent className="px-4 pb-3 pl-10">
          {source ? (
            <CodeViewer code={source} language={language} />
          ) : (
            <p className="text-xs text-muted-foreground">No source in the export.</p>
          )}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function typeOf(prop: JsonSchemaProperty): string {
  if (prop.items) return `${typeOf(prop.items)}[]`;
  if (prop.enum && prop.enum.length > 0) return prop.enum.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join(" | ");
  if (Array.isArray(prop.type)) return prop.type.join(" | ");
  return prop.type ?? "any";
}
