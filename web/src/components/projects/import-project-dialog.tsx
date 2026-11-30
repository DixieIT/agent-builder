"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, CircleX } from "lucide-react";
import { toast } from "sonner";
import { importProjectAction } from "@/app/projects/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ImportReport } from "@/core/library/import-service";

/** Creates a project from a Google CX Agent Studio export (.zip): its agents become Goose specs, its tools library tools. */
export function ImportProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<{ projectId: string; report: ImportReport } | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    const form = new FormData();
    form.set("kind", "ces");
    form.set("file", file);
    startTransition(async () => {
      const outcome = await importProjectAction(form);
      if ("ok" in outcome) {
        toast.error(outcome.message);
        return;
      }
      setResult(outcome);
      const { failed, imported } = outcome.report;
      if (failed === 0) toast.success(`Project created with ${imported} items`);
      else toast.error(`${failed} items failed`, { description: "See the list in the dialog." });
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setFile(null);
          setResult(null);
        }
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Import project</DialogTitle>
            <DialogDescription>
              A Google CX Agent Studio export (.zip). Agents become Goose specs, Python tools go to the library; callbacks, guardrails and
              built-in tools are listed as warnings.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="import-project-file">Exported app</Label>
            <Input id="import-project-file" type="file" accept=".zip" onChange={(e) => (setFile(e.target.files?.[0] ?? null), setResult(null))} />
          </div>
          {result ? (
            <ul className="max-h-72 divide-y overflow-auto rounded-xl border text-sm">
              {result.report.lines.map((line) => (
                <li key={`${line.kind}-${line.name}`} className="flex flex-col gap-0.5 px-3 py-1.5">
                  <span className="flex items-center gap-2">
                    {!line.ok ? (
                      <CircleX className="size-4 shrink-0 text-destructive" />
                    ) : line.warnings?.length ? (
                      <AlertTriangle className="size-4 shrink-0 text-chart-4" />
                    ) : (
                      <CheckCircle2 className="size-4 shrink-0 text-chart-2" />
                    )}
                    <span className="text-muted-foreground">{line.kind}</span>
                    <span className="truncate font-mono">{line.name}</span>
                  </span>
                  {[line.message, ...(line.warnings ?? [])].filter(Boolean).map((note) => (
                    <span key={note} className="pl-6 text-xs text-muted-foreground">
                      {note}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          ) : null}
          <DialogFooter>
            {result ? (
              <Button className="rounded-full" render={<Link href={`/projects/${encodeURIComponent(result.projectId)}`} onClick={() => onOpenChange(false)} />}>
                Open project
              </Button>
            ) : (
              <Button type="submit" className="rounded-full" disabled={pending || !file}>
                {pending ? "Importing…" : "Import"}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
