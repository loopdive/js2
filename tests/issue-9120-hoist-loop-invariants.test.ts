// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9120) What moves in front of a loop, what stays, and what programs answer. */
import { describe, expect, it } from "vitest";
import {
  asValueId,
  irVal,
  type IrFunction,
  type IrInstr,
  type IrInstrWhileLoop,
  type IrLabelId,
} from "../src/ir/nodes.js";
import { PREPARED_NUMBER_TO_STRING } from "../src/ir/program/number-to-string-target.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { hoistInvariants } from "../src/ir/passes/hoist-invariants.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";
import { expectSameAsRead } from "./helpers/packed-columns.js";
import { F64, bin, fn, forLoop, ifStmt, inTry, jump, num, read, whileLoop, write } from "./helpers/slot-ir.js";

const CELL = { kind: "boxed", inner: irVal({ kind: "f64" }) } as never;
const cellGet = (id: number, cell: number): IrInstr => ({
  kind: "refcell.get",
  cell: asValueId(cell),
  result: asValueId(id),
  resultType: F64,
});
const cellSet = (cell: number, value: number): IrInstr => ({
  kind: "refcell.set",
  cell: asValueId(cell),
  value: asValueId(value),
  result: null,
  resultType: null,
});
/** `90` is a number and `91` a cell, both parameters. */
const withCell = (instrs: IrInstr[], slotCount = 1): IrFunction => {
  const f = fn(instrs, slotCount);
  return { ...f, params: [...f.params, { value: asValueId(91), type: CELL, name: "c" }] };
};

const TEST = bin(80, "f64.lt", 90, 90);
const isLoop = ({ kind }: IrInstr): boolean => kind === "while.loop" || kind === "for.loop";

/** The kinds that the pass puts in front of the first loop, and the loop. */
function hoisted(instrs: IrInstr[], slotCount?: number): { front: string[]; loop: IrInstrWhileLoop } {
  const before = withCell(instrs, slotCount);
  const after = hoistInvariants(before);
  expect(verifyIrFunction(after).map(({ message }) => message)).toEqual([]);
  expectSameAsRead(after);
  const at = (f: IrFunction): number => f.blocks[0]!.instrs.findIndex(isLoop);
  const front = after.blocks[0]!.instrs.slice(at(before), at(after)).map((i) => (i.kind === "binary" ? i.op : i.kind));
  return { front, loop: after.blocks[0]!.instrs[at(after)] as IrInstrWhileLoop };
}

const root = (id: number, rand: number): IrInstr => ({
  kind: "unary",
  op: "f64.sqrt",
  rand: asValueId(rand),
  result: asValueId(id),
  resultType: F64,
});
const sine = (id: number, arg: number): IrInstr => ({
  kind: "intrinsic",
  id: "math.sin",
  version: 1,
  args: [asValueId(arg)],
  result: asValueId(id),
  resultType: F64,
});
/** `22 = sqrt(90 + 2)` */
const ROOT = [num(20, 2), bin(21, "f64.add", 90, 20), root(22, 21)];
const kinds = (instrs: readonly IrInstr[]): string[] => instrs.map(({ kind }) => kind);

describe("#9120 what moves in front of a loop", () => {
  it("moves a slow operator with copies of the cheap ones that it needs", () => {
    const { front, loop } = hoisted([TEST, whileLoop([], 80, [...ROOT, write(22)])]);
    expect(front).toEqual(["const", "f64.add", "unary"]);
    // What is left of the cheap ones is dead.
    expect(kinds(loop.body)).toEqual(["const", "binary", "slot.write"]);
  });

  it("moves through several loops", () => {
    const inner = { ...whileLoop([], 80, [...ROOT, write(22)]), loopLabel: 1 as IrLabelId } as IrInstr;
    const { front, loop } = hoisted([TEST, forLoop([], 80, [inner], [])]);
    expect(front).toEqual(["const", "f64.add", "unary"]);
    expect(kinds(loop.body)).not.toContain("unary");
  });

  it("moves out of a labeled block and out of a loop in a `try`", () => {
    const block = {
      kind: "labeled.block",
      label: 5 as IrLabelId,
      body: [...ROOT, write(22)],
      result: null,
      resultType: null,
    } as IrInstr;
    expect(hoisted([TEST, whileLoop([], 80, [block])]).front).toHaveLength(3);
    const guarded = hoistInvariants(fn([TEST, ...inTry([whileLoop([], 80, [...ROOT, write(22)])])]));
    const body = (guarded.blocks[0]!.instrs[1] as unknown as { body: IrInstr[] }).body;
    expect(kinds(body)).toEqual(["const", "binary", "unary", "while.loop"]);
  });

  it("moves the read of a slot that the loop does not write", () => {
    expect(hoisted([TEST, whileLoop([], 80, [read(20, 1), root(21, 20), write(21)])], 2).front).toEqual([
      "slot.read",
      "unary",
    ]);
  });

  it.each<[string, IrInstr[]]>([
    ["what the arm of a branch calculates", [ifStmt(80, [...ROOT, write(22)])]],
    ["what depends on a slot that the loop writes", [read(20), root(21, 20), write(21)]],
    ["cheap arithmetic", [num(20, 1), bin(21, "f64.add", 90, 20), write(21)]],
    ["a read that could fail, in the body", [cellGet(20, 91), write(20)]],
    ["a `Math` function that a jump may come before", [ifStmt(80, [jump("break")]), sine(20, 90), write(20)]],
  ])("leaves %s", (_, body) => {
    const f = withCell([TEST, whileLoop([], 80, body)]);
    expect(hoistInvariants(f)).toBe(f);
  });

  it("asks the condition of the first pass before a `Math` function", () => {
    const param = { kind: "loop.param", name: "i", result: asValueId(70), resultType: F64 } as const;
    const body = [sine(20, 90), write(20)];
    const loop = whileLoop([num(30, 9), bin(31, "f64.lt", 70, 30)], 31, body);
    const carried = { ...loop, params: [param], inits: [asValueId(1)], nexts: [asValueId(20)] } as IrInstr;
    const after = hoistInvariants(fn([num(1, 4), carried])).blocks[0]!.instrs;
    expect(kinds(after)).toEqual(["const", "const", "binary", "if", "while.loop"]);
    expect(after[2]).toMatchObject({ op: "f64.lt", lhs: 1, rhs: after[1]!.result });
    expect(after[3]).toMatchObject({ cond: after[2]!.result, then: [{ id: "math.sin" }], result: 20 });
  });

  it("moves a `Math` function alone where it runs in any case", () => {
    expect(hoisted([TEST, whileLoop([], 80, [sine(20, 90), write(20)], true)]).front).toEqual(["intrinsic"]);
  });
});

describe("#9749 native number formatting", () => {
  const format = (arg: number): IrInstr => ({
    kind: "call",
    target: PREPARED_NUMBER_TO_STRING,
    args: [asValueId(arg)],
    result: asValueId(20),
    resultType: { kind: "string" },
  });

  it("only formats an invariant number on entry, and leaves host calls alone", () => {
    const input = fn([TEST, whileLoop([], 80, [format(90)])]);
    expect(hoistInvariants(input)).toBe(input);
    const out = hoistInvariants(input, true);
    expect(verifyIrFunction(out)).toEqual([]);
    expect(out.blocks[0]!.instrs.slice(1)).toMatchObject([
      {
        kind: "if",
        cond: 80,
        result: 20,
        then: [{ kind: "call", args: [90] }],
        else: [{ kind: "const", value: { kind: "null", ty: { kind: "string" } } }],
      },
      { kind: "while.loop", body: [] },
    ]);
  });

  it("keeps a loop parameter in the loop even if it starts at a constant", () => {
    const param = { kind: "loop.param", name: "i", result: asValueId(70), resultType: F64 } as const;
    const loop = whileLoop([], 80, [format(70), bin(21, "f64.add", 70, 1)]);
    const input = fn([
      TEST,
      num(1, 1),
      { ...loop, params: [param], inits: [asValueId(1)], nexts: [asValueId(21)] } as IrInstr,
    ]);
    expect(hoistInvariants(input, true)).toBe(input);
  });

  it("keeps a changing argument, a conditional call and an early exit in the loop", () => {
    for (const body of [
      [read(2), format(2), write(90)],
      [ifStmt(80, [format(90)])],
      [ifStmt(80, [jump("break")]), format(90)],
    ]) {
      const input = fn([TEST, whileLoop([], 80, body)]);
      expect(hoistInvariants(input, true)).toBe(input);
    }
  });
});

describe("#9120 a read that fails for null", () => {
  const cond = [cellGet(30, 91), bin(31, "f64.lt", 90, 30)];

  it("moves from the condition, which always runs", () => {
    expect(hoisted([whileLoop(cond, 31, [])]).front).toEqual(["refcell.get"]);
  });

  it("moves from the body behind such a read of the same receiver", () => {
    expect(hoisted([whileLoop(cond, 31, [cellGet(32, 91), write(32)])]).front).toEqual(["refcell.get", "refcell.get"]);
  });

  it("moves from the body of a `do … while` up to the first jump", () => {
    const body = [cellGet(32, 91), write(32)];
    expect(hoisted([TEST, whileLoop([], 80, body, true)]).front).toEqual(["refcell.get"]);
    expect(hoisted([TEST, whileLoop([], 80, [ifStmt(80, [jump("break")]), ...body], true)]).front).toEqual([]);
  });

  it("stays where the loop writes the memory it reads", () => {
    expect(hoisted([whileLoop(cond, 31, [cellSet(91, 90)])]).front).toEqual([]);
  });
});

const PROGRAMS: Readonly<Record<string, string>> = {
  product: `const N = 7, A = new Float64Array(49), B = new Float64Array(49);
    export function run() {
      for (let i = 0; i < N * N; i++) { A[i] = i % 5; B[i] = i % 3; }
      let t = 0;
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        let s = 0;
        for (let l = 0; l < N; l++) s += A[i * N + l] * B[l * N + j];
        t = t * 3 % 1000 + s;
      }
      return t;
    }`,
  "a global that the loop changes": `let limit = 3;
    export function run() { let n = 0; for (let i = 0; i < limit; i++) { if (i < 5) limit++; n += Math.sqrt(limit); } return n; }`,
  "a global that a called function changes": `let limit = 3;
    function grow() { if (limit < 9) limit += 2; return limit; }
    export function run() { let n = 0; for (let i = 0; i < limit; i++) n += grow() * i; return n; }`,
  "an object that is null, with no pass": `
    function find(k) { return k > 2 ? { size: k } : null; }
    export function run() {
      let n = 0;
      for (let k = 0; k < 5; k++) { const o = find(k); for (let i = 0; o !== null && i < o.size; i++) n += o.size; }
      return n;
    }`,
  "a numeric prefix held for one inner loop, with a different suffix each time": `export function run() {
      let out = "";
      for (let outer = 0; outer < 4; outer++) {
        for (let i = 0; i < outer; i++) out += "[" + outer + ":" + i + "]";
      }
      return +(out === "[1:0][2:0][2:1][3:0][3:1][3:2]");
    }`,
  "a string that grows": `export function run() {
      let s = "ab", n = 0;
      for (let i = 0; i < s.length; i++) { if (s.length < 9) s += "c"; n += s.charCodeAt(i); }
      return n;
    }`,
  "an array that grows": `export function run() {
      const a = [1, 2]; let n = 0;
      for (let i = 0; i < a.length; i++) { if (a.length < 9) a.push(i); n += a[i] * a.length; }
      return n;
    }`,
  "a field that the loop writes": `export function run() {
      const o = { n: 4, k: 1.5 }; let s = 0;
      for (let i = 0; i < o.n; i++) { if (i === 2) o.n = 8; s += o.k * i; o.k += 0.5; }
      return s;
    }`,
  "a function of a fixed value": `export function run() {
      let s = 0;
      for (let k = 1; k < 5; k++) for (let i = 0; i < 4; i++) s += i * Math.sin(k) / Math.sqrt(k);
      return s;
    }`,
  "a function in a loop that a jump leaves, or that does nothing": `
    function f(m) { let n = 0; for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) { if (j >= m) break; n += Math.sin(i) * j; } return n; }
    function g(m) { let n = 0; for (let i = 0; i < 5; i++) for (let j = 0; j < m; j++) n += Math.pow(i, 1.5) * j; return n; }
    export function run() { return f(0) + f(3) * 10 + g(0) + g(3) * 100; }`,
  "a \`do … while\` that a jump leaves first": `let o = null;
    export function run() { let n = 1; do { if (n === 1) break; n += o.x; } while (n < 9); return n; }`,
};

describe.each(["standalone", "linear"] as const)("#9120 programs on %s", (target) => {
  it.each(Object.entries(PROGRAMS))("answers what the JS engine does for %s", async (_, source) => {
    expect((await runAll(source, ["run"], target)).values).toEqual([expected(source)]);
  });
});
