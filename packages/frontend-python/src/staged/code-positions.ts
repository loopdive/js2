// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python exposes columns as UTF-8 byte offsets, the parser counts UTF-16 code units. */
import type { PythonPosition } from "../diagnostics.js";
import { endOf } from "../expressions.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { counting } from "./iteration.js";
import { type Builtin, type CodeObject, int, NONE, tuple } from "./values.js";

const utf8 = new TextEncoder();
export const utf8Length = (text: string): number => utf8.encode(text).length;
export function byteOffset(source: string) {
  const lines = source.split("\n");
  return (p: PythonPosition) => int(utf8Length((lines[p.line - 1] ?? "").slice(0, p.column - 1)));
}

// AOT operations have their own instruction order. Keep the two-byte code
// units expected by traceback.py, independent of which branches executed.
const tables = new WeakMap<CodeObject, Map<Node, number>>();
function positions(code: CodeObject) {
  const known = tables.get(code);
  if (known) return known;
  const entries = new Map<Node, number>([[code.definition, 0]]);
  function visit(part: unknown): void {
    if (!part || typeof part !== "object") return;
    if (Array.isArray(part)) {
      for (const child of part) visit(child);
      return;
    }
    const node = part as Node & { kind?: string };
    if (node.kind !== "class" && node.kind !== "function" && node.kind !== "lambda")
      for (const [key, child] of Object.entries(part)) if (key !== "position" && key !== "annotation") visit(child);
    // An except clause is a line event even when it has no type expression.
    if (node.position && (node.kind || "body" in node) && !entries.has(node)) entries.set(node, entries.size * 2);
  }
  visit(code.body);
  tables.set(code, entries);
  return entries;
}

export function instructionOffset(code: CodeObject, at: Node): number {
  return positions(code).get(at) ?? -1;
}

export function codePositions(run: Evaluator, code: CodeObject, name: "co_lines" | "co_positions"): Builtin {
  return {
    kind: "builtin",
    name,
    call: ({ values, keywords }, at) => {
      if (values.length || keywords.size) return raise("TypeError", "code." + name + "() takes no arguments", at);
      const nodes = Array.from(positions(code).keys());
      const lines = name === "co_lines";
      const offset = lines || code.sourceText === undefined ? undefined : byteOffset(code.sourceText);
      return counting(
        run,
        lines ? "line_iterator" : "positions_iterator",
        (index) => {
          const node = nodes[index];
          if (!node) return;
          const line = int(node.position.line);
          if (lines) return tuple([int(index * 2), int((index + 1) * 2), line]);
          const end = endOf(node);
          return tuple([
            line,
            end ? int(end.line) : line,
            end && offset ? offset(node.position) : NONE,
            end && offset ? offset(end) : NONE,
          ]);
        },
        undefined,
        code,
      );
    },
  };
}
