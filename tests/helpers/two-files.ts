// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { compileMulti } from "../../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../../src/runtime.js";

type Exports = Record<string, (...args: unknown[]) => any>;

/** The text of a file that gets `names` from the file beside it, `./provider`. */
export const importing = (names: string, main: string): string => `import { ${names} } from "./provider";\n${main}`;

/** The exports of a JavaScript program of two files: `main`, which gets `names` from the file `provider`. */
export async function exportsOfTwoFiles(provider: string, names: string, main: string): Promise<Exports> {
  const files = { "/provider.js": provider, "/main.js": importing(names, main) };
  const result = await compileMulti(files, "/main.js", { allowJs: true, skipSemanticDiagnostics: true });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const imports = buildCompiledImports(result, { dateNow: Date.now }) as unknown as WebAssembly.Imports;
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, imports);
  return wrapCompiledExports(result, instance);
}

/** What each of `expressions` answers as text in such a program, after `prelude`; `!` and the message for a throw. */
export async function answersOfTwoFiles(
  provider: string,
  names: string,
  prelude: string,
  expressions: readonly string[],
): Promise<string[]> {
  const probes = expressions.map(
    (expression, i) =>
      `export function probe${i}() { try { return "" + (${expression}); } catch (e) { return "!" + e.message; } }`,
  );
  const exports = await exportsOfTwoFiles(provider, names, [prelude, ...probes].join("\n"));
  return expressions.map((_, i) => exports[`probe${i}`]!());
}
