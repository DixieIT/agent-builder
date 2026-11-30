"use client";

import "@xyflow/react/dist/style.css";

import { useMemo, useState, type CSSProperties } from "react";
import Link from "next/link";
import { ChevronRight, ExternalLink } from "lucide-react";
import { Controls, MarkerType, Position, ReactFlow, type Edge, type Node } from "@xyflow/react";
import { AgentTabs } from "@/components/systems/agent-tabs";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { agentSections, type AgentDescriptor } from "@/core/systems/agent-system";
import { cn } from "@/lib/utils";

/**
 * One node: the agent as its system describes it (its sections open in a dialog), the label of that system,
 * and `href`, the agent's own page (default: the agent in its system).
 */
export type GraphAgent = { id: string; descriptor: AgentDescriptor; systemLabel: string; href?: string };

type OpenSection = { node: string; tab: string };
export type GraphEdge = { from: string; to: string; via: string };

const NODE_WIDTH = 240;
const COLUMN_GAP = 280;
const ROW_GAP = 360;

/**
 * Rows by delegation depth, top to bottom: agents nobody delegates to (the delegators) sit on top,
 * and each sub-agent sits one row below the closest agent that calls it.
 * Agents caught in a cycle with no entry point land in the first row.
 */
function layout(agents: GraphAgent[], edges: GraphEdge[]): { depth: Map<string, number>; column: Map<string, GraphAgent[]> } {
  const incoming = new Map(agents.map((a) => [a.id, 0]));
  const outgoing = new Map(agents.map((a) => [a.id, [] as string[]]));
  for (const edge of edges) {
    outgoing.get(edge.from)?.push(edge.to);
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
  }

  const delegates = (id: string) => (outgoing.get(id)?.length ?? 0) > 0;
  const roots = agents
    .filter((a) => incoming.get(a.id) === 0)
    .sort((a, b) => Number(delegates(b.id)) - Number(delegates(a.id)));

  const depth = new Map<string, number>();
  const queue: string[] = [];
  for (const root of roots) {
    depth.set(root.id, 0);
    queue.push(root.id);
  }
  while (queue.length) {
    const id = queue.shift() as string;
    const next = (depth.get(id) ?? 0) + 1;
    for (const child of outgoing.get(id) ?? []) {
      if (!depth.has(child)) {
        depth.set(child, next);
        queue.push(child);
      }
    }
  }
  for (const agent of agents) if (!depth.has(agent.id)) depth.set(agent.id, 0);

  const column = new Map<string, GraphAgent[]>();
  for (const agent of agents) {
    const index = depth.get(agent.id) ?? 0;
    column.set(String(index), [...(column.get(String(index)) ?? []), agent]);
  }
  return { depth, column };
}

function toFlow(agents: GraphAgent[], edges: GraphEdge[], open: (section: OpenSection) => void) {
  const { depth, column } = layout(agents, edges);
  const widest = Math.max(...[...column.values()].map((list) => list.length), 1);

  const nodes: Node[] = agents.map((agent) => {
    const index = depth.get(agent.id) ?? 0;
    const members = column.get(String(index)) ?? [agent];
    const position = members.indexOf(agent);
    const offset = ((widest - members.length) * COLUMN_GAP) / 2;
    const { descriptor } = agent;
    const root = index === 0 && edges.some((edge) => edge.from === agent.id);
    return {
      id: agent.id,
      position: { x: offset + position * COLUMN_GAP, y: index * ROW_GAP },
      sourcePosition: Position.Bottom,
      targetPosition: Position.Top,
      data: {
        label: (
          <div className="flex flex-col text-left">
            <div className={cn("flex flex-col gap-1 rounded-t-[15px] px-3 py-2.5", root ? "bg-primary/15" : "bg-accent/60")}>
              <span className="truncate text-sm font-semibold">{descriptor.name}</span>
              {descriptor.description ? <span className="line-clamp-3 text-[11px] leading-snug text-muted-foreground">{descriptor.description}</span> : null}
            </div>
            <ul className="flex flex-col gap-0.5 p-1.5">
              {agentSections(descriptor).map((section) => (
                <li key={section.key}>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      open({ node: agent.id, tab: section.key });
                    }}
                    className={cn(
                      "nodrag flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs transition-colors hover:bg-accent",
                      section.empty && "text-muted-foreground",
                    )}
                  >
                    <span>{section.label}</span>
                    {section.count !== undefined ? <span className="tabular-nums text-muted-foreground">({section.count})</span> : null}
                    <ChevronRight className="ml-auto size-3 text-muted-foreground" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ),
      },
      style: {
        width: NODE_WIDTH,
        padding: 0,
        fontSize: 13,
        color: "var(--foreground)",
        background: "var(--card)",
        border: root ? "1.5px solid var(--primary)" : "1px solid var(--border)",
        borderRadius: 16,
        boxShadow: "0 6px 18px -10px color-mix(in oklab, var(--primary) 45%, transparent)",
        cursor: "pointer",
      } satisfies CSSProperties,
      ariaLabel: `${descriptor.name}, open agent`,
    };
  });

  const flowEdges: Edge[] = edges.map((edge) => ({
    id: `${edge.from}->${edge.to}`,
    source: edge.from,
    target: edge.to,
    type: "smoothstep",
    ariaLabel: `${edge.from} delegates to ${edge.to} via ${edge.via}`,
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    style: { stroke: "var(--muted-foreground)", strokeWidth: 1.25 },
  }));

  return { nodes, edges: flowEdges };
}

const THEME_VARIABLES = {
  "--xy-background-color-default": "transparent",
  "--xy-edge-stroke-default": "var(--muted-foreground)",
  "--xy-controls-button-background-color-default": "var(--card)",
  "--xy-controls-button-background-color-hover-default": "var(--accent)",
  "--xy-controls-button-color-default": "var(--foreground)",
  "--xy-controls-button-border-color-default": "var(--border)",
} as CSSProperties;

export function AgentGraph({ system, agents, edges }: { system: string; agents: GraphAgent[]; edges: GraphEdge[] }) {
  const [opened, setOpened] = useState<OpenSection | null>(null);
  const flow = useMemo(() => toFlow(agents, edges, setOpened), [agents, edges]);
  const current = opened ? agents.find((agent) => agent.id === opened.node) : undefined;

  if (agents.length === 0) {
    return <p className="text-sm text-muted-foreground">No agents to draw.</p>;
  }

  return (
    <>
      <div className="h-[640px] w-full overflow-hidden rounded-2xl border bg-background/50" style={THEME_VARIABLES}>
        <ReactFlow
          nodes={flow.nodes}
          edges={flow.edges}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          minZoom={0.3}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          onNodeClick={(_, node) => setOpened({ node: node.id, tab: "instructions" })}
        >
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>

      <Dialog open={current !== undefined} onOpenChange={(open) => !open && setOpened(null)}>
        {current && opened ? (
          <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
            <DialogHeader className="flex-row flex-wrap items-center gap-2 border-b px-5 py-3 pr-12">
              <DialogTitle className="text-xl font-semibold">{current.descriptor.name}</DialogTitle>
              {current.descriptor.model ? (
                <Badge variant="secondary" className="rounded-full font-mono">
                  {current.descriptor.model}
                </Badge>
              ) : null}
              <DialogDescription className="sr-only">{current.descriptor.description ?? current.systemLabel}</DialogDescription>
              <Link
                href={current.href ?? `/systems/${encodeURIComponent(system)}/${encodeURIComponent(current.descriptor.id)}`}
                className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "ml-auto rounded-full")}
              >
                <ExternalLink /> Open page
              </Link>
            </DialogHeader>
            <div className="min-h-0 overflow-y-auto">
              {/* key: a new agent or section remounts the tabs on the clicked section */}
              <AgentTabs
                key={`${opened.node}:${opened.tab}`}
                descriptor={current.descriptor}
                systemLabel={current.systemLabel}
                names={namesNear(current, agents, edges)}
                tab={opened.tab}
                onOpenAgent={(agentId) => {
                  const target = edges.find((edge) => edge.from === current.id && agents.find((a) => a.id === edge.to)?.descriptor.id === agentId);
                  if (target) setOpened({ node: target.to, tab: "instructions" });
                }}
              />
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}

/** Names of the agents this one delegates to, by their id in its own system (what sub-agent links carry). */
function namesNear(agent: GraphAgent, agents: GraphAgent[], edges: GraphEdge[]): Map<string, string> {
  const targets = edges.filter((edge) => edge.from === agent.id).map((edge) => agents.find((a) => a.id === edge.to)?.descriptor);
  return new Map(targets.filter((d): d is AgentDescriptor => d !== undefined).map((d) => [d.id, d.name]));
}
