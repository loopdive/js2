// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Programs made of TypeScript's own compiled text (`lib/typescript.js` of the installed package): everything up to one
 * of its source files, then a driver from `drivers/`. The program exports `inputs`, `prepare(i)` (the length of the
 * driver's text for input i) and `at(k)`.
 */
import { readFileSync } from "node:fs";
import inspector from "node:inspector/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts: typeof import("typescript") = require("typescript");
const LIB = dirname(require.resolve("typescript"));

/** The last source file each stage needs. The checker's needs nearly all of the compiler. */
export const STAGES = {
  scanner: "scanner.ts",
  parser: "parser.ts",
  binder: "binder.ts",
  checker: "expressionToTypeNode.ts",
} as const;
export type Stage = keyof typeof STAGES;

const EXPORTS = `
let __text = "";
export function inputs() { return INPUTS.length; }
export function prepare(i) { __text = run(i); return __text.length; }
export function at(k) { return __text.charCodeAt(k); }
`;

/** The library files of the checker's programs, by name: `lib.es2015.d.ts` and all that it refers to. */
function libraryFiles(): [string, string][] {
  const files = new Map<string, string>();
  const add = (name: string): void => {
    if (files.has(name)) return;
    const text = readFileSync(join(LIB, name), "utf8");
    files.set(name, text);
    for (const [, lib] of text.matchAll(/^\/\/\/ <reference lib="(.+)" \/>/gm)) add(`lib.${lib}.d.ts`);
  };
  add("lib.es2015.d.ts");
  return [...files];
}

/** The files of `lib/typescript.js` (its `text`) from the first one up to `last`, and the bundler's helpers they use. */
export function compilerText(last: string, text: string): string {
  const lines = text.split("\n");
  const banner = (file: string): number => {
    const line = lines.indexOf(`// src/${file}`);
    if (line < 0) throw new Error(`typescript.js has no part ${file}`);
    return line;
  };
  const start = banner(last);
  const end = lines.findIndex((line, index) => index > start && line.startsWith("// src/"));
  const helpers = lines
    .slice(lines.indexOf("var __defProp = Object.defineProperty;"), banner("typescript/typescript.ts"))
    .filter((line) => !line.startsWith("var __toCommonJS"));
  return [...helpers, ...lines.slice(banner("compiler/corePublic.ts"), end)].join("\n");
}

export function stageProgram(stage: Stage): string {
  const compiler = compilerText(`compiler/${STAGES[stage]}`, readFileSync(join(LIB, "typescript.js"), "utf8"));
  const driver = readFileSync(new URL(`drivers/${stage}.js`, import.meta.url), "utf8");
  const libs = stage === "checker" ? [`const LIBS = ${JSON.stringify(libraryFiles())};`] : [];
  return [compiler, ...libs, driver, EXPORTS].join("\n");
}

/** What the program at `path` gives in Node, and where the functions end that it called for that. */
export async function runInNode(path: string): Promise<{ texts: string[]; calledEnds: ReadonlySet<number> }> {
  const { href } = pathToFileURL(path);
  const session = new inspector.Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  const texts = driverTexts(await import(href));
  const { result } = await session.post("Profiler.takePreciseCoverage");
  session.disconnect();
  const { functions } = result.find(({ url }) => url === href)!;
  const called = functions.map(({ ranges }) => ranges[0]!).filter(({ count }) => count > 0);
  return { texts, calledEnds: new Set(called.map(({ endOffset }) => endOffset)) };
}

export type Driver = Record<"inputs" | "prepare" | "at", (value?: number) => number>;

export function driverText({ prepare, at }: Driver, index: number): string {
  const length = prepare(index);
  let text = "";
  for (let position = 0; position < length; position++) text += String.fromCharCode(at(position));
  return text;
}

function driverTexts(driver: Driver): string[] {
  return Array.from({ length: driver.inputs() }, (_, index) => driverText(driver, index));
}

/**
 * `text` with a throw as the body of each function that does not end at one of `calledEnds`. It tests the functions the
 * inputs need when the whole program is too large to compile; it says nothing about the others.
 */
export function withoutUncalled(text: string, calledEnds: ReadonlySet<number>): string {
  const kept: string[] = [];
  let from = 0;
  const visit = (node: import("typescript").Node): void => {
    if (ts.isFunctionLike(node) && "body" in node && node.body && !ts.isConstructorDeclaration(node)) {
      if (!calledEnds.has(node.end)) {
        const name = JSON.stringify(`left out: ${node.name?.getText() ?? "a function"}`);
        kept.push(text.slice(from, node.body.getStart()), `{ throw new Error(${name}); }`);
        from = node.body.end;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("program.mjs", text, ts.ScriptTarget.Latest, true));
  return [...kept, text.slice(from)].join("");
}
