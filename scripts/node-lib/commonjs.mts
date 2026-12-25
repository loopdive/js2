// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A CommonJS program as one script: its files unmodified, each in the function Node wraps it in, behind Node's own
 * modules (`src/node-library/`). The Prepared path has no CommonJS loader (#8573), so the program brings one.
 */
import { readFileSync } from "node:fs";
import { dirname } from "node:path";

import type { NodeLibrary } from "./lib-source.mts";
import { libraryFiles, libraryText, own, table, wrap } from "../../src/node-library/library-text.ts";
import { checkMembers } from "./program.mts";

/** What a `require` names: another file of the program, or one of Node's modules. */
export type RequireTarget = { readonly file: string } | { readonly builtin: string };

/** File name to specifier to target. A specifier without a target throws when it is required. */
export type RequireGraph = ReadonlyMap<string, ReadonlyMap<string, RequireTarget>>;

const FILE_PARAMETERS = "exports, require, module, __filename, __dirname";

function fileRecord(file: string, targets: ReadonlyMap<string, RequireTarget>): string {
  const text = readFileSync(file, "utf8");
  return table([
    ["directory", JSON.stringify(dirname(file))],
    file.endsWith(".json")
      ? ["json", JSON.stringify(text)]
      : ["compiled", wrap(FILE_PARAMETERS, text.replace(/^#!.*/, ""))],
    ["resolved", JSON.stringify(Object.fromEntries(targets))],
  ]);
}

/**
 * The script that runs `main` of `graph` in the directory `cwd`. A program that asked for something js2 does not provide
 * ends with an error, also where it caught the one thrown then.
 */
export function commonJsProgram(library: NodeLibrary, graph: RequireGraph, main: string, cwd: string): string {
  const targets = [...graph.values()].flatMap((file) => [...file.values()]);
  const builtins = new Set(targets.flatMap((target) => ("builtin" in target ? [target.builtin] : [])));
  const words = new Set([...graph.keys()].flatMap((file) => readFileSync(file, "utf8").match(/[\w$]+/g) ?? []));
  checkMembers(library, libraryFiles(library, [...builtins]));
  // Node's modules bring primordials and bindings, which a program of its own files alone does without.
  const requireBuiltin =
    builtins.size > 0
      ? `(${libraryText(library, [...builtins], (name) => words.has(name))})(gaps, ${JSON.stringify(cwd)})`
      : wrap("id", "gaps.push(id);\nthrow new Error(id);");
  return `(function () {
const gaps = [];
${own(library, "commonjs")}(
${table([...graph].map(([file, resolved]) => [file, fileRecord(file, resolved)]))},
${JSON.stringify(main)},
${requireBuiltin},
);
if (gaps.length > 0) throw new Error("not provided: " + gaps.join(", "));
})();
`;
}
