// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9522: a value keeps one number while it crosses, and every kind of object is still told apart.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapExports } from "../src/runtime.js";

type Program = Record<string, (...args: unknown[]) => any>;

const PROGRAM = `
class Point { constructor(x) { this.x = x; } }
const held = { name: "held" };
export function kinds() {
  const bare = Object.create(null);
  bare.a = 1;
  return { plain: { a: 1 }, bare, child: Object.create({ inherited: 1 }), point: new Point(3), list: [1, [2]],
    map: new Map([["k", { v: 1 }]]), set: new Set([1, "two"]), date: new Date(5), none: null, missing: undefined };
}
export function twice() { return [held, held, { held }]; }
export function sameTwice(first, second) { return first === second; }
export function echo(value) { return value; }
`;

describe.each(["standalone", "linear"] as const)("numbers of crossing values, %s", (target) => {
  const program = compile(PROGRAM, { fileName: "program.js", allowJs: true, ir: true, target }).then(
    async ({ success, errors, binary }) => {
      expect(success, JSON.stringify(errors)).toBe(true);
      return wrapExports((await WebAssembly.instantiate(binary, {})).instance) as Program;
    },
  );

  it("tells kinds of objects apart", async () => {
    const { plain, bare, child, point, list, map, set, date, none, missing } = (await program).kinds!();
    expect([plain.a, bare.a, Object.keys(child), point.x, list]).toEqual([1, 1, [], 3, [1, [2]]]);
    expect([map, set, date]).toEqual([new Map([["k", { v: 1 }]]), new Set([1, "two"]), new Date(5)]);
    expect([none, missing]).toEqual([null, undefined]);
  });

  it("gives an object one number, in both directions", async () => {
    const [first, second, holder] = (await program).twice!();
    expect(first).toEqual({ name: "held" });
    expect(second).toBe(first);
    expect(holder.held).toBe(first);
    const shared = { a: 1 };
    expect((await program).sameTwice!(shared, shared)).toBe(true);
    expect((await program).sameTwice!(shared, { a: 1 })).toBe(false);
  });

  it("starts afresh with every call", async () => {
    for (let round = 0; round < 100; round++) {
      const value = { round, text: `round ${round}`, list: [round, null, true, { round }] };
      expect((await program).echo!(value)).toEqual(value);
    }
  });
});
