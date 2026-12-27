// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9520) Which files of the program a Python file imports, for those who collect the files. */
import { PythonCompileError } from "../frontend/python/diagnostics.js";
import { isLibrary } from "../frontend/python/library.js";
import { parsePython } from "../frontend/python/parser.js";
import type { ImportedNames, Statement } from "../frontend/python/syntax.js";

/** The specifier for a Python module: `.a.b` or `a.b` is `./a/b`, `..a` is `../a`. */
export function specifierOf({ module }: Pick<ImportedNames, "module">): string {
  const name = module.replace(/^\.+/, "");
  const dots = module.length - name.length;
  return `${dots > 1 ? "../".repeat(dots - 1) : "./"}${name.replaceAll(".", "/")}`;
}

export const pythonSpecifiers = (text: string): readonly string[] =>
  statementsOf(text).flatMap((statement) =>
    statement.kind === "from" && !isLibrary(statement) ? [specifierOf(statement)] : [],
  );

/** None for a file that is no Python: compiling it says why. */
function statementsOf(text: string): readonly Statement[] {
  try {
    return parsePython(text);
  } catch (error) {
    if (error instanceof PythonCompileError) return [];
    throw error;
  }
}
