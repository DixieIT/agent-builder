import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { LiveIndicator } from "@/components/agents/live-indicator";
import { Logo } from "@/components/logo";
import { NavLinks } from "@/components/nav-links";
import { ProjectSidebar, type SidebarProject } from "@/components/projects/project-sidebar";
import { ThemeToggle } from "@/components/theme-toggle";
import { projectRepository } from "@/server/container";

async function listProjects(): Promise<{ projects: SidebarProject[]; problem?: string }> {
  try {
    const projects = await (await projectRepository()).list();
    return { projects: projects.map(({ id, name, description }) => ({ id, name, description })) };
  } catch (error) {
    return { projects: [], problem: error instanceof Error ? error.message : String(error) };
  }
}

/** The project list is read live, so it streams in its own Suspense boundary instead of blocking the shell. */
async function LiveProjectSidebar() {
  await connection();
  const { projects, problem } = await listProjects();
  return <ProjectSidebar projects={projects} problem={problem} />;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-7xl items-center gap-4 px-4 sm:px-6">
          <Link href="/agents" className="flex items-center gap-2.5">
            <Logo className="size-7" />
            <span className="font-heading text-lg font-semibold">Agent Builder</span>
          </Link>
          {/* usePathname is request data: stream it rather than block the shell */}
          <Suspense fallback={<nav className="ml-4 hidden sm:flex" />}>
            <NavLinks />
          </Suspense>
          <div className="ml-auto flex items-center gap-3">
            <LiveIndicator />
            <ThemeToggle />
          </div>
        </div>
      </header>
      <div className="flex flex-1">
        <Suspense fallback={<aside aria-label="Projects" className="sticky top-14 h-[calc(100svh-3.5rem)] w-14 shrink-0 border-r md:w-60" />}>
          <LiveProjectSidebar />
        </Suspense>
        <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-1 flex-col px-4 py-8 sm:px-6">{children}</div>
      </div>
    </div>
  );
}
