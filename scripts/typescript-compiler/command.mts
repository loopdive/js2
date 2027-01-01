// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10749) Writes the installed TypeScript's `tsc` as modules that js2 compiles to a program, with its library files read
 * ahead:
 *
 *   node --import tsx scripts/typescript-compiler/command.mts DIRECTORY
 *   js2 DIRECTORY/main.js --native --evaluate-start
 *
 * Node runs DIRECTORY/main.js too. `--watch` and `--generateTrace` are missing.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const LIB = dirname(createRequire(import.meta.url).resolve("typescript"));
const SYSTEM = /^var sys = \(\(\) => \{\n[\s\S]*?^\}\)\(\);\n/m;
const CLOCKS = /^function tryGetPerformance\(\) \{\n[\s\S]*?^var nativePerformanceHooks = .*\n/m;
const IS_NODE = /^function isNodeLikeSystem\(\) \{\n.*\n\}\n/m;
const NAMES = ["bindSourceFile", "combinePaths", "createSourceFile", "executeCommandLine", "matchFiles", "noop"];

/** `text` with `to` in place of `from`, which it has once. */
function replaced(text: string, from: string | RegExp, to: string): string {
  const parts = text.split(from);
  if (parts.length !== 2) throw new Error(`_tsc.js has ${parts.length - 1} places for ${from}`);
  return parts.join(to);
}

/** `tsc`'s own text without its last lines, which run it, and without the system and the clock it takes from Node. */
function compilerModule(): string {
  const [compiler] = readFileSync(join(LIB, "_tsc.js"), "utf8").split("\n// src/tsc/tsc.ts\n");
  let text = replaced(compiler!, SYSTEM, "var sys;\n");
  text = replaced(text, CLOCKS, "var nativePerformanceHooks;\n");
  // Only for debugging and `--generateTrace`. A program that names `console` or `process` loads Node's at first, which asks
  // for the arguments.
  text = replaced(text, "console.log(formatControlFlowGraph(flowNode))", "formatControlFlowGraph(flowNode)");
  text = replaced(text, 'fs = require("fs");', "throw new Error();").replaceAll("process.pid", "0");
  text = replaced(text, IS_NODE, "function isNodeLikeSystem() {\n  return false;\n}\n");
  text = replaced(text, "var timeorigin = timestamp();", "var timeorigin;");
  text = replaced(
    text,
    "  return (fileName, languageVersionOrOptions, onError) => {\n    let text;\n",
    "  return (fileName, languageVersionOrOptions, onError) => {\n    const kept = keptSourceFile(fileName, languageVersionOrOptions);\n    if (kept) return kept;\n    let text;\n",
  );
  return `${text}
var keptSourceFile = noop;
export function keepSourceFiles(find) { keptSourceFile = find; }
export function startSystem(system) { patchWriteFileEnsuringDirectory(system); sys = system; timeorigin = timestamp(); }
export { ${NAMES.join(", ")} };
`;
}

const directory = process.argv[2];
if (!directory) throw new Error("name a directory");
mkdirSync(directory, { recursive: true });
const texts = readdirSync(LIB)
  .filter((name) => /^lib\..*\.d\.ts$/.test(name) || name === "lib.d.ts")
  .map((name) => [name, readFileSync(join(LIB, name), "utf8")]);
writeFileSync(join(directory, "compiler.js"), compilerModule());
writeFileSync(join(directory, "texts.js"), `export const TEXTS = ${JSON.stringify(texts)};\n`);
writeFileSync(join(directory, "package.json"), `{ "type": "module" }\n`);
for (const name of ["libraries.js", "main.js"])
  copyFileSync(new URL(`command/${name}`, import.meta.url), join(directory, name));
