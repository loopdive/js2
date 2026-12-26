// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** js2's hash functions (`src/stdlib/digests`), on which its global `crypto` stands too, as bindings `digests/<name>`. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const DIGESTS = fileURLToPath(new URL("../../src/stdlib/digests/", import.meta.url));

export const digestBindings = (): string[] =>
  readdirSync(DIGESTS).map((file) => `digests/${file.replace(/\.ts$/, "")}`);

/** The module of the binding `name` as the body of a function: `export` and `import` become what a binding does instead. */
export function digestBinding(name: string): string | undefined {
  const path = name.startsWith("digests/") ? `${DIGESTS}${name.slice("digests/".length)}.ts` : undefined;
  if (path === undefined || !existsSync(path)) return undefined;
  const options = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext };
  const script = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: options }).outputText;
  const exported = [...script.matchAll(/^export (?:const|class|function) (\w+)/gm)].map(([, member]) => member);
  const text = script
    .replace(/^export (?=const|class|function)/gm, "")
    .replace(
      /^import (\{.*\}) from "\.\/(.+)\.js";$/gm,
      'const $1 = requireBuiltin.library.internalBinding("digests/$2");',
    );
  return `"use strict";\n${text}module.exports = { ${exported.join(", ")} };\n`;
}
