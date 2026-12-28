// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10232) On linear memory a program that only prints holds its finished text, and not the code that finishes one.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

type Run = (...operands: number[]) => number;

async function build(source: string, entries: Readonly<Record<string, number>>) {
  const program = typedEntryProgram(
    source,
    Object.entries(entries).map(([name, arity]) => ({ name, arity })),
  );
  const built = await compilePreparedBenchmark(program, { target: "linear", optimizeLevel: 3 });
  if (!built.ok) throw new Error(built.error);
  return started(built.binary);
}
async function buildModule(source: string) {
  const { success, binary, errors } = await compile(source, { fileName: "program.ts", target: "linear", optimize: 3 });
  if (!success) throw new Error(errors.map(({ message }) => message).join("\n"));
  return started(binary);
}
function started(binary: Uint8Array) {
  const module = new WebAssembly.Module(binary as BufferSource);
  const exports = new WebAssembly.Instance(module).exports as Record<string, Run>;
  return { size: binary.length, exports };
}

describe("#10232 a program that only prints", () => {
  it("holds its text and little else", async () => {
    const { size, exports } = await buildModule(
      `console.log("hel" + ["lo"][0]); export function twice(n: number): number { return n * 2; }`,
    );
    expect(size).toBeLessThan(1000);
    expect([printedText(exports), printedText(exports), exports.twice!(4)]).toEqual(["hello\n", "hello\n", 8]);
  });

  it("prints a text of many parts", async () => {
    const { exports } = await build(
      `for (let i = 0; i < 300; i++) console.log("line " + i, "\u00e4\u20ac"); export function same(n) { return n; }`,
      { same: 1 },
    );
    expect(printedText(exports)).toBe(Array.from({ length: 300 }, (_, i) => `line ${i} \u00e4\u20ac\n`).join(""));
  });

  it("goes on printing when it is called", async () => {
    const { exports } = await build(
      `console.log("start"); export function log(n) { console.log("n" + n); return n; }`,
      {
        log: 1,
      },
    );
    expect(printedText(exports)).toBe("start\n");
    exports.log!(1);
    exports.log!(2);
    expect(printedText(exports)).toBe("start\nn1\nn2\n");
  });

  it("keeps the exports that change something", async () => {
    const { exports } = await build(
      `let count = 0; const seen = [0]; console.log("start");
      export function next() { return ++count; }
      export function see() { seen[0] += 2; return seen[0]; }
      export function read(n) { return seen[0] + count + n; }`,
      { next: 0, see: 0, read: 1 },
    );
    expect(exports.read!(0)).toBe(0);
    expect([exports.next!(), exports.next!(), exports.see!(), exports.see!(), exports.read!(1)]).toEqual([
      1, 2, 2, 4, 7,
    ]);
    expect(printedText(exports)).toBe("start\n");
  });

  it("still throws, and prints after that", async () => {
    const { exports } = await build(
      `console.log("start"); export function check(n) { if (n > 1) throw new Error("too much"); return n; }`,
      { check: 1 },
    );
    expect(() => exports.check!(2)).toThrow();
    expect([exports.check!(1), printedText(exports)]).toEqual([1, "start\n"]);
  });

  it("does the work of a function where it is called", async () => {
    const source = (steps: string) => `console.log("start");
      export function sum(): number { let s = 0; for (let i = 0; i < ${steps}; i++) s = (s * 31 + i) % 1000003; return s; }`;
    // More than a start may take: the text is finished all the same, so nobody ran the loop.
    const { size, exports } = await buildModule(source("1e11"));
    expect(size).toBeLessThan(1000);
    expect(printedText(exports)).toBe("start\n");
  });

  it("keeps a text in parts that take less room", async () => {
    const { size, exports } = await buildModule(
      `const text = "x".repeat(250); for (let i = 0; i < 350; i++) console.log(text + "€");`,
    );
    expect(size).toBeLessThan(50_000);
    expect(printedText(exports)).toBe(("x".repeat(250) + "€\n").repeat(350));
  });

  it("frees what a call left that ran out of stack, before one that frees its own memory", async () => {
    const { exports } = await buildModule(`console.log("start");
      function fill(n: number): number { const o = new Float64Array(64); o[n & 63] = n; return fill(n + 1) + o[n & 7]!; }
      export function run(n: number): number { return n < 0 ? fill(n) : n * 2; }`);
    for (let n = 0; n < 1200; n++) expect(() => exports.run!(-1)).toThrow(RangeError);
    expect(exports.run!(1)).toBe(2);
  });
});
