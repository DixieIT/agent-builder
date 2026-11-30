type InputSchema = { type: "object"; properties: Record<string, { type?: string; description?: string }>; required: string[] };

/** JSON Schema from the Python signature (`def f(a: str, b: Optional[int] = None)`) and the docstring's Args section. */
export function inputSchema(code: string, fnName: string, docstring: string): InputSchema {
  const signature = new RegExp(`def ${fnName}\\(([\\s\\S]*?)\\)\\s*(->[^:]*)?:`).exec(code)?.[1] ?? "";
  const docs = argDocs(docstring);
  const properties: InputSchema["properties"] = {};
  const required: string[] = [];
  for (const param of splitTopLevel(signature)) {
    const match = /^\s*(\w+)\s*(?::\s*([^=]+?))?\s*(=\s*(.+))?\s*$/.exec(param);
    if (!match || match[1] === "self" || param.trim().startsWith("*")) continue;
    const [, name, type = "", hasDefault] = match;
    properties[name] = { type: jsonType(type), ...(docs[name] ? { description: docs[name] } : {}) };
    if (!hasDefault) required.push(name);
  }
  return { type: "object", properties, required };
}

function jsonType(pythonType: string): string {
  const t = pythonType.replace(/Optional\[(.*)\]/, "$1").trim();
  if (/^(str)\b/.test(t)) return "string";
  if (/^(int)\b/.test(t)) return "integer";
  if (/^(float)\b/.test(t)) return "number";
  if (/^(bool)\b/.test(t)) return "boolean";
  if (/^(list|List)\b/.test(t)) return "array";
  if (/^(dict|Dict)\b/.test(t)) return "object";
  return "string";
}

/** Commas outside brackets: `a: dict[str, Any], b: int` -> two params. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if ("[(".includes(char)) depth++;
    if ("])".includes(char)) depth--;
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += char;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/** Google-style `Args:` section: `name (type): text` plus deeper-indented continuation lines. */
function argDocs(docstring: string): Record<string, string> {
  const docs: Record<string, string> = {};
  const lines = docstring.split("\n");
  const start = lines.findIndex((line) => /^\s*Args:\s*$/.test(line));
  if (start === -1) return docs;
  let current: string | undefined;
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(Returns|Raises|Yields):/.test(line)) break;
    const arg = /^\s*(\w+)\s*\([^)]*\):\s*(.*)$/.exec(line);
    if (arg) {
      current = arg[1];
      docs[current] = arg[2].trim();
    } else if (current && line.trim()) docs[current] += ` ${line.trim()}`;
  }
  return docs;
}
