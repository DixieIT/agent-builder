"use client";

import { useTheme } from "next-themes";
// Imported directly, not through next/dynamic({ ssr: false }): the editor renders an empty container on the
// server and loads Monaco in an effect, so it needs no client-only bailout (which dev reports as an error).
import { Editor, type Monaco } from "@monaco-editor/react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Agent instructions: CES references ({@TOOL: name}, {@AGENT: name}), template variables ({{var}}, {var}),
 * XML-style section tags (<persona>) and markdown headings and bullets.
 */
function registerInstructions(monaco: Monaco) {
  if (monaco.languages.getLanguages().some((language: { id: string }) => language.id === "instructions")) return;
  monaco.languages.register({ id: "instructions" });
  monaco.languages.setMonarchTokensProvider("instructions", {
    tokenizer: {
      root: [
        // `@name` in a Monarch regex is an attribute reference: `[@]` matches a literal @.
        [/\{[@]TOOL:\s*[^}]+\}/, "tool-ref"],
        [/\{[@]AGENT:\s*[^}]+\}/, "agent-ref"],
        [/\{\{[^}]+\}\}|\{\$?[\w.]+\}/, "variable"],
        [/<\/?[A-Za-z_][\w-]*>/, "tag"],
        [/^\s*#{1,6}\s.*$/, "heading"],
        [/^\s*([-*]|\d+\.)\s/, "bullet"],
        [/"[^"\n]*"/, "quote"],
      ],
    },
  });
}

/** Bubble design system colors (globals.css) as Monaco themes: soft lilac keywords, teal strings, pink comments. */
export function defineBubbleThemes(monaco: Monaco) {
  registerInstructions(monaco);
  monaco.editor.defineTheme("bubble-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "db6fae", fontStyle: "italic" },
      { token: "keyword", foreground: "6e54b8", fontStyle: "bold" },
      { token: "string", foreground: "1f8d94" },
      { token: "number", foreground: "e0703f" },
      { token: "type", foreground: "a8851c" },
      { token: "delimiter", foreground: "4a5670" },
      { token: "key", foreground: "6e54b8" },
      { token: "string.key.json", foreground: "6e54b8" },
      { token: "string.value.json", foreground: "1f8d94" },
      { token: "tool-ref", foreground: "1f8d94", fontStyle: "bold underline" },
      { token: "agent-ref", foreground: "c2408a", fontStyle: "bold underline" },
      { token: "variable", foreground: "e0703f", fontStyle: "bold" },
      { token: "tag", foreground: "6e54b8", fontStyle: "bold" },
      { token: "heading", foreground: "6e54b8", fontStyle: "bold" },
      { token: "bullet", foreground: "db6fae" },
      { token: "quote", foreground: "4a5670", fontStyle: "italic" },
    ],
    colors: {
      "editor.background": "#f4f8fb",
      "editor.foreground": "#131a28",
      "editorLineNumber.foreground": "#b7a9de",
      "editorLineNumber.activeForeground": "#6e54b8",
      "editor.lineHighlightBackground": "#f1d6e655",
      "editor.selectionBackground": "#c9bdf0aa",
      "editorCursor.foreground": "#db6fae",
      "editorIndentGuide.background1": "#e3dcf5",
      "scrollbarSlider.background": "#c9bdf066",
      "scrollbarSlider.hoverBackground": "#b9a3ec99",
    },
  });
  monaco.editor.defineTheme("bubble-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "f4a6d3", fontStyle: "italic" },
      { token: "keyword", foreground: "b9a3ec", fontStyle: "bold" },
      { token: "string", foreground: "aee6e8" },
      { token: "number", foreground: "ffae8f" },
      { token: "type", foreground: "f0dc96" },
      { token: "delimiter", foreground: "9aa6bd" },
      { token: "key", foreground: "b9a3ec" },
      { token: "string.key.json", foreground: "b9a3ec" },
      { token: "string.value.json", foreground: "aee6e8" },
      { token: "tool-ref", foreground: "aee6e8", fontStyle: "bold underline" },
      { token: "agent-ref", foreground: "f4a6d3", fontStyle: "bold underline" },
      { token: "variable", foreground: "ffae8f", fontStyle: "bold" },
      { token: "tag", foreground: "b9a3ec", fontStyle: "bold" },
      { token: "heading", foreground: "b9a3ec", fontStyle: "bold" },
      { token: "bullet", foreground: "f4a6d3" },
      { token: "quote", foreground: "9aa6bd", fontStyle: "italic" },
    ],
    colors: {
      "editor.background": "#161e2e",
      "editor.foreground": "#e6eef5",
      "editorLineNumber.foreground": "#5a5480",
      "editorLineNumber.activeForeground": "#b9a3ec",
      "editor.lineHighlightBackground": "#2a254566",
      "editor.selectionBackground": "#5b4a9a88",
      "editorCursor.foreground": "#f4a6d3",
      "editorIndentGuide.background1": "#2a3550",
      "scrollbarSlider.background": "#9b82d044",
      "scrollbarSlider.hoverBackground": "#9b82d077",
    },
  });
}

export function useBubbleTheme(): string {
  const { resolvedTheme } = useTheme();
  return resolvedTheme === "dark" ? "bubble-dark" : "bubble-light";
}

/** Read-only code in Monaco, sized to its content up to `maxHeight` px. */
export function CodeViewer({ code, language, maxHeight = 480 }: { code: string; language: string; maxHeight?: number }) {
  const theme = useBubbleTheme();
  const height = Math.min(maxHeight, Math.max(80, code.split("\n").length * 19 + 24));
  return (
    <div className="overflow-hidden rounded-2xl border shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]">
      <Editor
        height={height}
        language={language}
        theme={theme}
        value={code}
        beforeMount={defineBubbleThemes}
        loading={<Skeleton className="size-full rounded-none" />}
        options={{
          readOnly: true,
          domReadOnly: true,
          minimap: { enabled: false },
          fontSize: 13,
          lineHeight: 19,
          scrollBeyondLastLine: false,
          wordWrap: "on",
          renderLineHighlight: "none",
          padding: { top: 12, bottom: 12 },
          roundedSelection: true,
          cursorSmoothCaretAnimation: "on",
          smoothScrolling: true,
          scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false },
          overviewRulerLanes: 0,
          folding: true,
          stickyScroll: { enabled: false },
        }}
      />
    </div>
  );
}
