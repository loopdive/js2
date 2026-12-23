// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — the Temporal library does not notice what the program does to the built-ins. The tests of the types and of the
// compiled table (#8712) also run their programs with replaced built-ins.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { freshRealmOut } from "./helpers/node-out.js";
import { RULED_MODULES, programDependences } from "./helpers/temporal-built-in-scan.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";

describe("the rule for the modules", () => {
  it("holds in every module but intrinsics.ts", () => {
    expect(programDependences(RULED_MODULES)).toEqual([]);
  }, 60_000);

  it.each([
    ["built-in indexOf", "export const f = (list: string[]) => list.indexOf('');"],
    ["built-in TypeError", "export const f = () => new TypeError('');"],
    ["array iterator", "export function f(list: number[]) { for (const x of list) if (x) return x; return 0; }"],
    ["array iterator", "export const f = (list: number[]) => { const [first] = list; return first; };"],
    ["array iterator", "export const f = (list: number[]) => [0, ...list];"],
    ["Symbol.hasInstance", "export const f = (x: object, C: { new (): object }) => x instanceof C;"],
    ["regular expression", "export const f = () => /a/;"],
    ["field that may be missing", "export interface Fields { readonly year?: number }"],
    ["field that may be missing", "export const f = () => ({}) as { year: number };"],
    ["element that may be missing", "export const f = (list: number[]) => { list[7] = 1; };"],
    ["public property of a type", "export class C { get x() { return 1; } }\nexport const f = (c: C) => c.x;"],
    ["public property of a type", "export class C { get x() { return 1; } }\nexport const f = ({ x }: C) => x;"],
  ])("finds a use of %s", (what, source) => {
    const directory = mkdtempSync(join(tmpdir(), "temporal-scan-"));
    try {
      const file = join(directory, "sample.ts");
      writeFileSync(file, source);
      expect(programDependences([file])).toEqual([`sample.ts: ${what}: ${source.split("\n").at(-1)}`]);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});

const LIBRARY = linkedTemporalLibrary();

describe("in node", () => {
  it("reads no absent field of its own records from Object.prototype", () => {
    const program = `${LIBRARY}
var bag = Object.assign(Object.create(null), { year: 2020, monthCode: "M02", day: 1, calendar: undefined });
var called = false;
Object.prototype.month = 7;
Object.defineProperty(Object.prototype, "year", { set: function () { called = true; }, configurable: true });
var out = Temporal.PlainDate.from(bag).toString() + called;`;
    expect(freshRealmOut(program)).toBe("2020-02-01false");
  });

  it("keeps the clock that it started with", () => {
    const program = `${LIBRARY}\nDate.now = () => 5;\nvar out = Temporal.Now.instant().epochMilliseconds === 5;`;
    expect(freshRealmOut(program)).toBe("false");
  });
});
