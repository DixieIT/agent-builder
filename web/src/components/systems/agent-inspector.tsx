import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Pencil } from "lucide-react";
import { Fragment } from "react";
import { AgentTabs } from "@/components/systems/agent-tabs";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentNotFoundError } from "@/core/shared/errors";
import type { AgentSystem } from "@/core/systems/agent-system.port";
import { cn } from "@/lib/utils";

/**
 * One agent of any agent system, inspected: capabilities, instructions, skills, sub-agents, source.
 * Used by the systems routes and the project routes; the caller decides where links go.
 */
export async function AgentInspector({
  system,
  agentId,
  backHref,
  hrefFor,
  tab,
}: {
  system: AgentSystem;
  agentId: string;
  /** Where the back arrow goes. */
  backHref: string;
  /** URL of another agent in the same system (sub-agent links). */
  hrefFor: (agentId: string) => string;
  /** Tab to open first (a section key, "skills" or "source"); default "instructions". */
  tab?: string;
}) {
  const descriptor = await system.describe(agentId).catch((error: unknown) => {
    if (error instanceof AgentNotFoundError) notFound();
    throw error;
  });
  const info = system.info();
  const names = new Map((await system.list()).map((listing) => [listing.id, listing.name]));

  return (
    <div className="overflow-hidden rounded-3xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
        <Tooltip>
          <TooltipTrigger
            render={<Link href={backHref} aria-label={`Back to ${info.label}`} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "rounded-full")} />}
          >
            <ArrowLeft />
          </TooltipTrigger>
          <TooltipContent>{info.label}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger render={<h1 className="truncate text-2xl font-semibold" />}>{descriptor.name}</TooltipTrigger>
          <TooltipContent className="max-w-80">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-foreground">Id</dt>
              <dd className="font-mono break-all">{descriptor.id}</dd>
              <dt className="text-muted-foreground">System</dt>
              <dd>{info.label}</dd>
              {descriptor.description ? (
                <>
                  <dt className="text-muted-foreground">Description</dt>
                  <dd>{descriptor.description}</dd>
                </>
              ) : null}
              {descriptor.facts.map((fact) => (
                <Fragment key={fact.label}>
                  <dt className="text-muted-foreground">{fact.label}</dt>
                  <dd className="break-all">{fact.value}</dd>
                </Fragment>
              ))}
            </dl>
          </TooltipContent>
        </Tooltip>
        {descriptor.model ? (
          <Badge variant="secondary" className="rounded-full font-mono">
            {descriptor.model}
          </Badge>
        ) : null}
        {descriptor.editPath ? (
          <Tooltip>
            <TooltipTrigger
              render={<Link href={descriptor.editPath} aria-label="Edit" className={cn(buttonVariants({ size: "icon" }), "ml-auto rounded-full")} />}
            >
              <Pencil />
            </TooltipTrigger>
            <TooltipContent>Edit</TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      <AgentTabs descriptor={descriptor} systemLabel={info.label} names={names} tab={tab} subAgentHref={hrefFor} />
    </div>
  );
}

/** Placeholder shown while an agent inspector loads. */
export function AgentInspectorSkeleton() {
  return (
    <div className="overflow-hidden rounded-3xl border bg-card" aria-busy="true" aria-label="Loading agent">
      <div className="flex items-center gap-3 border-b px-5 py-3">
        <Skeleton className="size-9 rounded-full" />
        <Skeleton className="h-7 w-48 rounded-full" />
        <Skeleton className="h-5 w-24 rounded-full" />
        <Skeleton className="ml-auto size-9 rounded-full" />
      </div>
      <div className="border-b px-5 py-2">
        <Skeleton className="h-8 w-96 rounded-lg" />
      </div>
      <div className="flex flex-col gap-3 p-5">
        {Array.from({ length: 2 }, (_, i) => (
          <div key={i} className="flex flex-col divide-y rounded-2xl border bg-background/50">
            <div className="px-4 py-2.5">
              <Skeleton className="h-4 w-40" />
            </div>
            {Array.from({ length: 3 }, (_, j) => (
              <div key={j} className="flex items-center gap-3 px-4 py-2">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-4 flex-1" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
