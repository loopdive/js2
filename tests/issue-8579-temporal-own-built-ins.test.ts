// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — the Temporal library does not notice what the program does to the built-ins. The test of each type also runs its
// program with replaced built-ins.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { builtInUses } from "./helpers/built-in-trace.js";
import { ANSWERS_SCRIPT, EXPECTED, namedAnswers } from "./helpers/temporal-answer-table.js";
import { builtInPlaces, ruledFiles } from "./helpers/temporal-built-in-scan.js";
import { TEMPORAL_MODULES, linkedTemporalLibrary } from "./helpers/temporal-library.js";

/** A caller in another realm. Only `Date` is the library's: `toTemporalInstant` is a method of it. */
function askTable(Temporal: unknown, library: typeof globalThis): void {
  const answers = runInContext(`${ANSWERS_SCRIPT}\nanswers();`, createContext({ Temporal, Date: library.Date }));
  // The trace makes every member of Date.prototype a getter.
  expect(namedAnswers(answers)).toEqual({ ...EXPECTED, "toInstant.writable": "undefined" });
}

describe("the running library", () => {
  it("reads no built-in and no public member of its types", () => {
    const library = `(() => { ${linkedTemporalLibrary()}\nreturn Temporal; })()`;
    expect(builtInUses(library, askTable)).toEqual([]);
  });

  // In node only: the Prepared path cannot replace a global.
  it.each([
    ["RangeError", "Temporal.Duration.from('P1')"],
    ["TypeError", "Temporal.Duration.from(5)"],
  ])("throws the first %s after the program replaced it", (name, call) => {
    const program = `var first = ${name}; ${name} = class {}; try { ${call}; } catch (error) { error instanceof first; }`;
    expect(runInNewContext(`${linkedTemporalLibrary()}\n${program}`)).toBe(true);
  });

  it.each([
    ["Array.prototype.indexOf", "const key = 'indexOf'; [1][key](1);"],
    ["Array.prototype.toString", "`${[1]}`;"],
    ["Array.prototype.Symbol(Symbol.iterator)", "let first; ({ a: [first] } = { a: [1] });"],
    ["Array.prototype.1", "const list = [1]; list[1] += 1;"],
    ["String.prototype.3", "'abc'[3];"],
    ["Function.prototype.call", "(() => 1).call();"],
    ["TypeError", "globalThis['Type' + 'Error'];"],
    ["Object.prototype.month", "({}).month;"],
    ["Object.prototype.month", "const fields = {}; fields.month = 1;"],
    ["C.prototype.year", "c.year;"],
    ["C.prototype.toString", "`${c}`;"],
  ])("is seen reading %s", (property, line) => {
    const library = `({ C: class { get year() { return 1; } toString() { return ""; } }, f(c) {\n${line}\n} })`;
    expect(builtInUses(library, ({ C, f }) => f(new C()))).toContainEqual({ line, property });
  });

  it("is not seen reading what it has", () => {
    expect(builtInUses("() => ({ month: 1 }).month + [1, 2][1] + 'abc'.length", (f) => f())).toEqual([]);
  });
});

describe("the source of the library", () => {
  it("names a built-in only in intrinsics.ts", () => {
    expect(builtInPlaces(ruledFiles(TEMPORAL_MODULES))).toEqual([]);
  }, 60_000);

  it.each([
    ["indexOf", "(list: string[]) => list.indexOf('')"],
    ["indexOf", "(list?: string[]) => list?.['indexOf']('')"],
    ["indexOf", "(list: string[]) => { const { indexOf: find } = list; return find; }"],
    ["TypeError", "() => new TypeError('')"],
    ["TypeError", "() => ({ TypeError })"],
    ["array iterator", "(list: number[]) => { for (const x of list) return x; }"],
    ["array iterator", "(list: number[]) => { const [first] = list; return first; }"],
    ["array iterator", "(list: number[]) => [0, ...list]"],
    ["assignment pattern", "(list: number[], o: { x: number }) => { [o.x] = list; }"],
    ["inherited names", "(o: object) => 'year' in o"],
    ["Symbol.hasInstance", "(x: object, C: { new (): object }) => x instanceof C"],
    ["regular expression", "() => /a/"],
    ["promise", "async () => 1"],
  ])("is seen using %s", (what, source) => {
    const directory = mkdtempSync(join(tmpdir(), "temporal-scan-"));
    try {
      const file = join(directory, "sample.ts");
      writeFileSync(file, `export const f = ${source};`);
      expect(builtInPlaces([file])).toEqual([`sample.ts: ${what}: export const f = ${source};`]);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
