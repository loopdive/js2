// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Parts of js2's own library that Node's bindings stand on, as bindings such as `cryptography/<name>`. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const STDLIB = fileURLToPath(new URL("../../src/stdlib/", import.meta.url));
const FOLDERS = ["cryptography/", "compression/", "http2-protocol/"];

export const stdlibBindings = (): string[] =>
  FOLDERS.flatMap((folder) =>
    readdirSync(STDLIB + folder)
      .filter((file) => file.endsWith(".ts"))
      .map((file) => folder + file.slice(0, -".ts".length)),
  );

/** The module of js2's part `name` as the body of a function: `export` and `import` become what a binding does instead. */
export function stdlibBinding(name: string): string | undefined {
  const folder = FOLDERS.find((part) => name.startsWith(`bindings/${part}`));
  const path = `${STDLIB}${name.slice("bindings/".length)}.ts`;
  if (!folder || !existsSync(path)) return undefined;
  const options = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext };
  const script = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: options }).outputText;
  const exported = [...script.matchAll(/^export (?:const|class|function) (\w+)/gm)].map(([, member]) => member);
  const text = script
    .replace(/^export (?=const|class|function)/gm, "")
    .replace(
      /^import (\{.*\}) from "\.\/(.+)\.js";$/gm,
      `const $1 = requireBuiltin.library.internalBinding("${folder}$2");`,
    );
  return `"use strict";\n${text}module.exports = { ${exported.join(", ")} };\n`;
}
