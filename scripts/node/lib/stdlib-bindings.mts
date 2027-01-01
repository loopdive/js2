// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Parts of js2's own library that Node's bindings stand on, as bindings such as `cryptography/<name>`. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const STDLIB = fileURLToPath(new URL("../../../src/stdlib/", import.meta.url));
const FOLDERS = ["bytes/", "certificates/", "compression/", "cryptography/", "http2-protocol/", "tls-protocol/"];

export const stdlibBindings = (): string[] =>
  FOLDERS.flatMap((folder) =>
    readdirSync(STDLIB + folder)
      .filter((file) => file.endsWith(".ts"))
      .map((file) => folder + file.slice(0, -".ts".length)),
  );

/** The module of js2's part `name` as the body of a function: `export` and `import` become what a binding does instead. */
function translated(name: string): string | undefined {
  const folder = FOLDERS.find((part) => name.startsWith(`bindings/${part}`));
  const path = `${STDLIB}${name.slice("bindings/".length)}.ts`;
  if (!folder || !existsSync(path)) return undefined;
  const options = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext };
  const script = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: options }).outputText;
  // `export const [FIRST, SECOND] = …` exports two.
  const exported = [...script.matchAll(/^export (?:const|class|function\*?) (?:(\w+)|\[([\w, ]+)\])/gm)].map(
    ([, member, members]) => member ?? members,
  );
  // TypeScript writes `export {};` for a file of types.
  const all = script.match(/^export (?!\{\})/gm) ?? [];
  if (exported.length !== all.length) throw new Error(`${path} exports in a way unknown here`);
  const text = script
    .replace(/^export (?=const|class|function)/gm, "")
    .replace(
      /^import (\{.*\}) from "(\.\.?\/.+)\.js";$/gm,
      (_, members, file) => `const ${members} = requireBuiltin.library.internalBinding("${posix.join(folder, file)}");`,
    );
  return `"use strict";\n${text}module.exports = { ${exported.join(", ")} };\n`;
}

const known = new Map<string, string | undefined>();

/** As {@link translated}, which takes TypeScript a while. */
export function stdlibBinding(name: string): string | undefined {
  if (!known.has(name)) known.set(name, translated(name));
  return known.get(name);
}
