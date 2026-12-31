// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9591: a function that a module exports has a typed body for direct calls, as one that it keeps for itself. */
import { describe, expect, it } from "vitest";
import { checkModules, compiled, directCalls, namedCalls, run } from "./helpers/sealed-programs.js";

const ENTRY = `class Entry { constructor(n) { this.n = n; } }`;

/** `list.mjs` and `main.mjs` answer as in the JS engine, and the calls of these functions by name are direct. */
async function agrees(list: string, main: string, named: readonly string[], sealed = ["Entry"]): Promise<void> {
  for (const target of ["standalone", "linear"] as const) {
    await checkModules({ "list.mjs": `${ENTRY} ${list}`, "main.mjs": main }, sealed, target);
    expect(namedCalls().filter((name) => name !== "test" && name !== "u")).toEqual(named);
  }
}

describe("#9591 calls of exported functions", { timeout: 120_000 }, () => {
  it("are direct from another module, a default one's too", () =>
    agrees(
      `const a = []; export function add(n) { a.push(new Entry(n)); } export function at(i) { return a[i]; }
       export default function size() { return a.length; }`,
      `import size, { add, at } from "./list.mjs";
       export function test() { add(1.5); add(2); return [at(0).n + at(1).n, at(2), size()].join(); }`,
      ["add", "at", "size"],
    ));

  it("are direct beside uses of the function as a value", () =>
    agrees(
      `export function of(n) { return new Entry(n).n; }`,
      `import { of } from "./list.mjs"; import * as all from "./list.mjs";
       export function test() { return [of(1), [2, 3].map(of), all.of(4), of.name, of.length].join(); }`,
      ["of"],
    ));

  it("go through the function object where it is async, a generator, or gets a new value", () =>
    agrees(
      `export async function later(n) { return n; } export function* each(n) { yield n; }
       export function first(n) { return new Entry(n).n; } export function swap() { first = (n) => -n; }`,
      `import { later, each, first, swap } from "./list.mjs";
       export function test() { const old = first(1); swap(); return [later(1) instanceof Promise, ...each(2), old, first(1)].join(); }`,
      ["swap"],
    ));

  it("leave the export as it is for the host, which can pass what the program never does", async () => {
    const source = `${ENTRY} export function next(i: number): number { return i + 1; }
      function test() { return String(new Entry(next(1)).n + next(2)); }`;
    for (const target of ["standalone", "linear"]) {
      const { binary } = await compiled(source, "real", { target });
      expect(namedCalls()).toContain("next");
      const { next } = (await WebAssembly.instantiate(binary as BufferSource, {})).instance.exports;
      expect((next as (i: number) => number)(0.5)).toBe(1.5);
    }
  });

  it("are direct where JSDoc or TypeScript calls a function or method private", () =>
    agrees(
      `/** @deprecated @private */ export function old(n) { return new Entry(n).n; }
       export class Box { constructor(n) { this.n = n; } /** @private */ get() { return this.n; } }`,
      `import { old, Box } from "./list.mjs"; export function test() { return old(1) + new Box(2).get(); }`,
      ["old"],
      ["Box", "Entry"],
    ));

  it("are direct for a private method of TypeScript", async () => {
    const source = `class A { n: number; constructor(n: number) { this.n = n; }
      private one() { return this.n; } two() { return this.one() * 2; } }
      function test() { return "" + new A(3).two(); }`;
    expect((await run(source)).answer).toBe("6");
    expect(directCalls()).toEqual(["new A(3).two", "this.one"]);
  });

  // Such an answer is a number or undefined: a sum and a variable that hold plain numbers take it as they take NaN.
  it.each([
    ["added to a sum", "let sum = 0; for (let i = 0; i < n; i++) sum += at(i); return sum;"],
    ["added in place", "let sum = 0; for (let i = 0; i < n; i++) sum = sum + at(i); return sum;"],
    ["kept in a module's variable", "return [first, first + 1, missing, missing === undefined].join();"],
    [
      "kept in a variable that gets more",
      "let last = 0; for (let i = 0; i < n; i++) last = at(i); return [last, last === undefined].join();",
    ],
  ])("can give an element of a typed array that is not there, %s", (_, body) =>
    agrees(
      `const a = new Float64Array(2); a[0] = 1.5; const entry = new Entry(1); export function at(i) { return a[i]; }`,
      `import { at } from "./list.mjs"; const first = at(0); const missing = at(7);
       function use(n) { ${body} } export function test() { return [use(2), use(3)].join(); }`,
      ["at", "use"],
    ),
  );

  // The read of the method and the call share the receiver, though its box is made late (`?.` tests the number itself).
  it.each(["", "var l = [1.5, 2]; l.push(3);"])("can be a field whose method an optional chain calls %s", (list) =>
    checkModules(
      {
        "main.mjs": `${ENTRY} export function test() { ${list} const a = new Entry(1); const b = new Entry(undefined); const { n } = a;
          return [a.n?.toFixed(2), b.n?.toFixed(2), a.n.toFixed?.(1), a.n?.toString(), n?.valueOf()].join(); }`,
      },
      ["Entry"],
    ),
  );
});
