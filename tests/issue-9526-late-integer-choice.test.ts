// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9526 — on the IR path the front end leaves numbers as f64, and the middle end alone picks the ones that are stored
 * and computed as an i32. It has to see through what only the front end's proof on the source saw through before: a
 * bound that was checked in front of the loop, `try` and `switch`.
 */
import { describe, expect, it } from "vitest";
import { slotSsaOf, type SlotDef } from "../src/ir/analysis/slot-ssa.js";
import { asValueId, type IrFunction, type IrInstr } from "../src/ir/index.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { fn, inTry, jump, num, read, switchOn, whileLoop, write } from "./helpers/slot-ir.js";

/** The values that a read may see. */
function seenBy(f: IrFunction, readId: number): string[] {
  const found = new Set<string>();
  const visited = new Set<SlotDef>();
  const visit = (def: SlotDef): void => {
    if (visited.has(def)) return;
    visited.add(def);
    if (def.kind === "merge") def.inputs.forEach(visit);
    else if (def.kind === "guarded") visit(def.def);
    else found.add(def.kind === "write" ? `write:${def.write.value}` : def.kind);
  };
  visit(slotSsaOf(f)!.reaching.get(asValueId(readId))!);
  return [...found].sort();
}

const set = (value: number): IrInstr[] => [num(value, value), write(value)];

const thrown: IrInstr = { kind: "throw", value: asValueId(90), result: null, resultType: null } as IrInstr;

describe("#9526 SSA view over `try` and `switch`", () => {
  it("a handler sees what any instruction of the block left, the code behind it only what was left at the ends", () => {
    const f = fn([...set(1), ...inTry([...set(2), ...set(3)], [read(10), ...set(4)]), read(11)]);
    expect(seenBy(f, 10)).toEqual(["write:1", "write:2", "write:3"]);
    expect(seenBy(f, 11)).toEqual(["write:3", "write:4"]);
  });

  it("a handler that throws leaves nothing behind", () => {
    const f = fn([...set(1), ...inTry(set(2), [...set(3), thrown]), read(10)]);
    expect(seenBy(f, 10)).toEqual(["write:2"]);
  });

  it("a `finally` sees what the block and the handler left at any place", () => {
    const f = fn([...set(1), ...inTry([...set(2), ...set(3)], set(4), [read(10)]), read(11)]);
    expect(seenBy(f, 10)).toEqual(["write:1", "write:2", "write:3", "write:4"]);
    expect(seenBy(f, 11)).toEqual(["write:3", "write:4"]);
  });

  it("a `finally` writes in front of what a jump out of the block or of the handler leads to", () => {
    const left = (handler?: IrInstr[]) =>
      fn([...set(1), whileLoop([], 90, [...inTry([...set(2), jump("break")], handler, set(3))]), read(10)]);
    expect(seenBy(left(), 10)).toEqual(["write:1", "write:3"]);
    expect(seenBy(left([...set(4), jump("break")]), 10)).toEqual(["write:1", "write:3"]);
  });

  it("two of them write in the order in which they run", () => {
    const inner = inTry([...set(2), jump("break")], undefined, set(3));
    const f = fn([...set(1), whileLoop([], 90, [...inTry(inner, undefined, [read(10), ...set(4)])]), read(11)]);
    expect(seenBy(f, 10)).toEqual(["write:1", "write:2", "write:3"]);
    expect(seenBy(f, 11)).toEqual(["write:1", "write:4"]);
  });

  it("a slot that the caught value is stored in is unknown from there on", () => {
    const f = fn([...set(1), ...inTry([], [read(10)], [read(11)], 0), read(12)]);
    expect(seenBy(f, 10)).toEqual(["unknown"]);
    expect(seenBy(f, 11)).toContain("unknown");
    expect(seenBy(f, 12)).toEqual(["unknown", "write:1"]);
  });

  it("a case starts behind the dispatch or falls in from the one above it", () => {
    const cases = (tests: (number | null)[]) => ({
      ...switchOn(1, []),
      tests,
      bodies: [set(2), [read(10), ...set(3), { ...jump("break"), label: 7 }], set(4)],
    });
    const behind = (tests: (number | null)[]) => fn([...set(1), cases(tests) as IrInstr, read(11)], 2);
    expect(seenBy(behind([0, 1, 2]), 10)).toEqual(["write:1", "write:2"]);
    expect(seenBy(behind([0, 1, 2]), 11)).toEqual(["write:1", "write:3", "write:4"]);
    expect(seenBy(behind([0, 1, null]), 11)).toEqual(["write:3", "write:4"]);
  });
});

async function compiled(body: string, front = ""): Promise<{ run: () => unknown; wat: string }> {
  const result = await compile(`${front}\nexport function run(): number { ${body} }`, {
    target: "standalone",
    fileName: "late.ts",
    emitWat: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return { run: instance.exports.run as () => unknown, wat: result.wat };
}

const ITEMS = "const a = [1, 2, 3]; let s = 0;";

describe("#9526 the middle end finds the words (Prepared standalone)", () => {
  // Each loop has a copy behind a check of its bound, and the counter is an i32 in that one.
  it.each<[string, string]>([
    ["a bound that is checked", `const n = +"7.5"; ${ITEMS} for (let i = 0; i < n; i++) s += a[i % 3]; return s;`],
    ["a difference of one", `const n = +"3.5"; ${ITEMS} for (let i = 0; i < n - 1; i++) s += a[i]; return s;`],
    ["a bound in a variable", `let n = +"4"; ${ITEMS} for (let i = 0; i < n; i++) s += a[i % 3]; n++; return s + n;`],
    [
      "the bounds of two loops",
      `const n = +"3", k = +"4"; ${ITEMS} for (let i = 0; i < n; i++) for (let j = 0; j < k + i; j++) s += a[(i + j) % 3]; return s;`,
    ],
  ])("%s keeps its counter in an i32", async (_name, body) => {
    const { run, wat } = await compiled(body);
    expect(run()).toBe(new Function(body)());
    expect(wat).toMatch(/\(local \$\$loop_i i32\)/);
  });

  it.each<[string, string]>([
    [
      "past the checked bound",
      `const n = +"2e9"; ${ITEMS} for (let i = 0; i < n; i += 5e8) s += i + a[i % 3]; return s;`,
    ],
    ["NaN", `const n = +"x"; ${ITEMS} for (let i = 0; i < n; i++) s += a[i % 3]; return s;`],
    [
      "Infinity",
      `const n = +"Infinity"; ${ITEMS} for (let i = 0; i < n; i++) { s += a[i % 3]; if (i > 9) break; } return s;`,
    ],
  ])("a bound that is %s takes the other copy", async (_name, body) => {
    expect((await compiled(body)).run()).toBe(new Function(body)());
  });

  it.each<[string, string]>([
    ["`try`", "try { for (let i = 0; i < 9; i++) h = (h * 31 + i) | 0; } catch { h = 1; }"],
    [
      "a handler",
      "for (let i = 0; i < 9; i++) { try { if (i & 1) throw 1; h = (h + i) | 0; } catch { h = (h * 3) | 0; } }",
    ],
    ["`finally`", "for (let i = 0; i < 9; i++) { try { if (i > 5) break; h = (h + i) | 0; } finally { h ^= 3; } }"],
    [
      "`switch`",
      "for (let i = 0; i < 9; i++) switch (i & 3) { case 0: h = (h + 1) | 0; case 1: h ^= 5; break; default: h <<= 1; }",
    ],
  ])("a variable written in %s is an i32", async (_name, statements) => {
    const body = `let h = 7; ${statements} return h;`;
    const { run, wat } = await compiled(body);
    expect(run()).toBe(new Function(body)());
    expect(wat).toMatch(/\(local \$\$(slot|loop)_h i32\)/);
    expect(wat).not.toMatch(/\(local \$\$(slot|loop)_h f64\)/);
  });

  it.each<[string, string]>([
    ["that ends the loop", "for (let i = 0; i < n; i++) { if (i * i > n) break; k = i + 1; s += a[i % 3]; }"],
    ["around a write", "for (let i = 0; i < n; i++) { if (i * i <= n) k = i; s += a[i % 3]; }"],
    ["of a loop's own", "for (let i = 0; i < n; i++) for (let j = 2; j * j <= n; j++) s += a[(i + j) % 3];"],
  ])("a square compared with a checked bound %s", async (_name, statements) => {
    const body = `const n = +"50"; const a = [1, 2, 3]; let s = 0, k = 7; ${statements} return s * 100 + k;`;
    expect((await compiled(body)).run()).toBe(new Function(body)());
  });

  it("a truth value made an integer by `| 0` is an index", async () => {
    const body = "const a = [10, 20, 30]; let s = 0; for (let i = 0; i < 5; i++) s += a[Number(i > 2) | 0]; return s;";
    expect((await compiled(body)).run()).toBe(70);
  });

  it("a function that suspends, which the middle end leaves out, keeps the front end's choice", async () => {
    const loop = "let h = 0; for (let i = 0; i < 50; i++) h = (h * 31 + i) | 0;";
    const { run, wat } = await compiled("return g().next().value as number;", `function* g() { ${loop} yield h; }`);
    expect(run()).toBe(new Function(`${loop} return h;`)());
    expect(wat).toMatch(/\(func \$g\w*state_\d+[^\n]*\n\s*local\.get 0\s+local\.get 1\s+i32\.mul/);
  });

  it("a number that an exception may leave stays an f64", async () => {
    const body = "let h = 7; try { h = 0.5; if (h < 1) throw 1; h = 3; } catch { h = h * 2; } return h;";
    expect((await compiled(body)).run()).toBe(1);
  });

  it("a value from inside a block is there behind it, where the handler leaves", async () => {
    const body = `const n = +"5"; let h = 0; for (let i = 0; i < 3; i++) { try { h = (n + i) | 0; } catch { return -1; } h = (h * 2) | 0; } return h;`;
    expect((await compiled(body)).run()).toBe(14);
  });

  it("`x | 0` of a word leaves no instruction", async () => {
    const { run, wat } = await compiled(
      "let x = 5; let y = 0; for (let i = 0; i < 50; i++) { x = (x ^ i) & 255; y = (y + x) | 0; } return y;",
    );
    expect(run()).toBe(
      new Function(
        "let x = 5, y = 0; for (let i = 0; i < 50; i++) { x = (x ^ i) & 255; y = (y + x) | 0; } return y;",
      )(),
    );
    expect(wat.slice(wat.indexOf("(func $run"))).not.toMatch(/i32\.or/);
  });
});
