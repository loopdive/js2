// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4376: the long top-level code of a module becomes several functions, and does what it did as one.
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { compile, type CompileOptions } from "../src/index.js";
import {
  MODULE_INIT_CHUNK_MAX_AST_NODES,
  MODULE_INIT_CHUNK_MAX_ENTRIES,
  moduleInitChunksRequired,
  planModuleInitChunks,
} from "../src/shared/module-init-chunk-plan.js";
import { disableForEachChildMeter, enableForEachChildMeter, readForEachChildCalls } from "../src/ts-api.js";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const FILE_NAME = "issue-4376-module-init-chunking.ts";
/** Enough statements to end one function and begin the next. */
const FILL = Array.from({ length: MODULE_INIT_CHUNK_MAX_ENTRIES + 4 }, () => "phase = phase + 1;").join("\n");
const PHASE = "let phase: number = 0;";
const DEFAULT_PREPARED_ROUTE_SOURCE = [
  "let phase: number = 0;",
  ...Array.from({ length: MODULE_INIT_CHUNK_MAX_ENTRIES * 2 + 8 }, () => "phase = phase + 1;"),
  "export function probe(): number { return phase; }",
].join("\n");
const INLINE_CALLER_BOUNDARY_SOURCE = [
  // This stays below the inliner's single-caller cap but is much larger than
  // one planned leaf. Without a caller boundary it would be copied into the
  // first helper after planning.
  `function expand(value: number): number { return value${" + 1".repeat(80)}; }`,
  "let phase: number = 0;",
  "phase = expand(phase);",
  ...Array.from({ length: MODULE_INIT_CHUNK_MAX_ENTRIES * 2 }, () => "phase = phase + 1;"),
  "export function probe(): number { return phase; }",
].join("\n");
const SOURCE_INLINE_CALLER_BOUNDARY_SOURCE = [
  // This body is below `INLINE_MAX_INSTRS`, so the direct source inliner
  // would copy it into every planned leaf without the chunk-context admission
  // guard. Sixteen calls would then exceed the source-budget leaf bound.
  "function sourceExpand(value: number): number { return value + 1 + 1 + 1; }",
  "let phase: number = 0;",
  ...Array.from({ length: MODULE_INIT_CHUNK_MAX_ENTRIES * 2 }, () => "phase = sourceExpand(phase);"),
  "export function probe(): number { return phase; }",
].join("\n");

/** A module whose first function ends between `declaration` and `write`; the write throws, after it read its value. */
const lateWrite = (declaration: string, write: string) => `${declaration}
let phase = 0;
let seen = "nothing", effects = 0;
${FILL}
try { ${write}; seen = "stored"; } catch (error) { seen = error.name; }
export function probe() { return seen + effects + phase; }`;

/** The write comes in the first function and the declaration in the second. */
const earlyWrite = (declaration: string, write: string) => `let phase = 0;
let seen = "nothing", effects = 0;
try { ${write}; seen = "stored"; } catch (error) { seen = error.name; }
${FILL}
${declaration}
export function probe() { return seen + effects + phase; }`;

const WRITES: readonly (readonly [declaration: string, write: string])[] = [
  ["const locked = 1;", "locked += 2"],
  ["const locked = 1;", "locked++"],
  ["const locked = 1;", "++locked"],
  ["const [locked] = [1];", "locked = (effects = 1)"],
  ["const { locked } = { locked: 1 };", "locked++"],
  ["const [locked] = [1];", "for (locked of [(effects = 1)]) {}"],
  ["const [locked] = [1];", "for ([locked] of [[effects = 1]]) {}"],
];

/** Static fields, closures, `continue` and a caught error on both sides of an end. */
const SEMANTIC_SOURCE = [
  "var phase: number = 0;",
  ...Array.from({ length: MODULE_INIT_CHUNK_MAX_ENTRIES - 2 }, () => "phase = phase + 1;"),
  "class Marker { static marker: number = (phase = phase * 10 + 7); }",
  "phase = phase * 10 + 8;",
  ...Array.from({ length: MODULE_INIT_CHUNK_MAX_ENTRIES - 2 }, () => "phase = phase;"),
  "let f = (): number => phase * 10 + 2;",
  "f = (): number => phase * 10 + 3;",
  "phase = f();",
  "outer: for (let i = 0; i < 3; i += 1) { if (i === 1) continue outer; phase = phase * 10 + i; }",
  "export function probe(): number { return phase; }",
].join("\n");

const PROGRAMS: readonly (readonly [name: string, source: string])[] = [
  ["many statements", DEFAULT_PREPARED_ROUTE_SOURCE],
  ["a large function with one caller", INLINE_CALLER_BOUNDARY_SOURCE],
  ["a small function with many callers", SOURCE_INLINE_CALLER_BOUNDARY_SOURCE],
  ["static fields, closures and labels", SEMANTIC_SOURCE],
  [
    "a function with the name of a part",
    `export function __module_init_chunk_0(value: number): number { return value + 16; }
${PHASE}
${FILL}
export function probe() { return 1 + __module_init_chunk_0(82) + phase; }`,
  ],
  [
    "a const of a block with the name of a variable",
    `let value: number = 1; { const value: number = 2; } ${PHASE}
${FILL}
value += 2;
export function probe() { return value; }`,
  ],
  [
    "a variable of a static block with the name of a const",
    `const locked: number = 2;
class C { static value: number = 0; static { let locked: number = 1; locked += 2; C.value = locked; } }
${PHASE}
${FILL}
export function probe() { return C.value * 10 + locked; }`,
  ],
  [
    "a caught error",
    `${PHASE}
${FILL}
try { phase = phase * 10 + 1; throw 7; } catch (error) { phase = phase * 10 + 2; }
${FILL}
export function probe() { return phase; }`,
  ],
  [
    "patterns, rest elements and for-of",
    `let first: any, rest: any, last: any; ${PHASE}
${FILL}
[first, ...rest] = [1, 2, 3]; for ({ a: last } of [{ a: 4 }, { a: 5 }]) phase += last;
${FILL}
export function probe() { return first + rest.join() + last + phase; }`,
  ],
];

const agrees = async (source: string, options: CompileOptions = {}) => {
  const [js2, node] = [await js2Exports(source, options), await nodeExports(source)];
  expect(js2.probe!()).toBe(node.probe!());
};
const SCRIPT_FILE: CompileOptions = { fileName: "main.js", allowJs: true };

describe("#4376: long top-level code", () => {
  it("counts all nested AST children before applying the source-entry budget", () => {
    // The large binary expression is a LATER child of CallExpression. Returning
    // Array#push's number from the forEachChild callback would stop at the callee
    // and incorrectly leave both source entries in one chunk.
    const terms = Array.from({ length: MODULE_INIT_CHUNK_MAX_AST_NODES }, () => "1").join(" + ");
    const source = analyzeSource(`consume(${terms});\nphase = 1;`, FILE_NAME).sourceFile;
    const entries = source.statements.map((node) => ({ node }));
    const chunks = planModuleInitChunks(entries);

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toEqual([entries[0]]);
    expect(chunks[1]).toEqual([entries[1]]);
  });

  it("memoizes complete-entry weights across admission and final planning", () => {
    const source = analyzeSource(
      Array.from({ length: MODULE_INIT_CHUNK_MAX_ENTRIES + 1 }, (_, index) => `phase = phase + ${index};`).join("\n"),
      FILE_NAME,
    ).sourceFile;
    const entries = source.statements.map((node) => ({ node }));
    enableForEachChildMeter();
    try {
      expect(moduleInitChunksRequired(entries)).toBe(true);
      const firstCalls = readForEachChildCalls();
      expect(planModuleInitChunks(entries)).toHaveLength(2);
      expect(firstCalls).toBeGreaterThan(0);
      expect(readForEachChildCalls()).toBe(firstCalls);
    } finally {
      disableForEachChildMeter();
    }
  });

  it("is cut", async () => {
    const result = await compile(DEFAULT_PREPARED_ROUTE_SOURCE, { deferTopLevelInit: true, emitWat: true });
    const parts = watFunctionNames(result.wat).filter((name) => /^__module_init_chunk_\d+$/.test(name));
    expect(parts.length).toBeGreaterThan(1);
  });

  it.each(PROGRAMS)("answers as Node: %s", (_, source) => agrees(source));

  it.each(WRITES)("throws where it writes a const of an earlier part: %s %s", (declaration, write) =>
    agrees(lateWrite(declaration, write), SCRIPT_FILE),
  );

  it.each(WRITES)("throws where it writes a const of a later part: %s %s", (declaration, write) =>
    agrees(earlyWrite(declaration, write), SCRIPT_FILE),
  );

  it("goes on after a top-level await", async () => {
    const { probe } = await js2Exports(
      `${PHASE}\n${FILL}\nawait 0;\n${FILL}\nexport function probe() { return phase; }`,
    );
    expect(probe!()).toBe(2 * (MODULE_INIT_CHUNK_MAX_ENTRIES + 4));
  });
});
