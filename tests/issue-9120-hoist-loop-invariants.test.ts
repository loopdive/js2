// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9120) What moves in front of a loop, what stays, and what programs answer. */
import { describe, expect, it } from "vitest";
import {
  asValueId,
  irVal,
  verifyIrFunction,
  type IrFunction,
  type IrInstr,
  type IrInstrWhileLoop,
  type IrLabelId,
} from "../src/ir/index.js";
import { hoistInvariants } from "../src/ir/passes/hoist-invariants.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";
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
  const at = (f: IrFunction): number => f.blocks[0]!.instrs.findIndex(isLoop);
  const front = after.blocks[0]!.instrs.slice(at(before), at(after)).map((i) => (i.kind === "binary" ? i.op : i.kind));
  return { front, loop: after.blocks[0]!.instrs[at(after)] as IrInstrWhileLoop };
}

const ADD = [num(20, 2), bin(21, "f64.add", 90, 20)];

describe("#9120 what moves in front of a loop", () => {
  it("moves a calculation with a copy of its constant, and what is made of its result", () => {
    const { front, loop } = hoisted([TEST, whileLoop([], 80, [...ADD, bin(22, "f64.sub", 21, 90), write(22)])]);
    expect(front).toEqual(["const", "f64.add", "f64.sub"]);
    expect(loop.body.map(({ kind }) => kind)).toEqual(["const", "slot.write"]);
  });

  it("moves the condition itself", () => {
    const { front, loop } = hoisted([whileLoop([TEST], 80, [num(20, 1), write(20)])]);
    expect(front).toEqual(["f64.lt"]);
    expect(loop.cond).toEqual([]);
  });

  it("moves through several loops", () => {
    const inner = { ...whileLoop([], 80, [...ADD, write(21)]), loopLabel: 1 as IrLabelId } as IrInstr;
    const { front, loop } = hoisted([TEST, forLoop([], 80, [inner], [])]);
    expect(front).toEqual(["const", "f64.add"]);
    // The copy that the inner loop left is dead now.
    expect(loop.body.map(({ kind }) => kind)).toEqual(["const", "while.loop"]);
  });

  it("moves out of a labeled block and out of a loop in a `try`", () => {
    const block = { kind: "labeled.block", label: 5 as IrLabelId, body: [...ADD, write(21)], result: null } as IrInstr;
    expect(hoisted([TEST, whileLoop([], 80, [{ ...block, resultType: null } as IrInstr])]).front).toHaveLength(2);
    const guarded = hoistInvariants(fn([TEST, ...inTry([whileLoop([], 80, [...ADD, write(21)])])]));
    expect(guarded.blocks[0]!.instrs[1]).toMatchObject({
      body: [{ kind: "const" }, { kind: "binary" }, { kind: "while.loop" }],
    });
  });

  it.each<[string, IrInstr[]]>([
    ["what the arm of a branch calculates", [ifStmt(80, [...ADD, write(21)])]],
    ["what depends on a slot that the loop writes", [read(20), bin(21, "f64.add", 90, 20), write(21)]],
    ["a constant", [num(20, 1), write(20)]],
    ["a read that could fail, in the body", [cellGet(20, 91), write(20)]],
  ])("leaves %s", (_, body) => {
    const f = withCell([TEST, whileLoop([], 80, body)]);
    expect(hoistInvariants(f)).toBe(f);
  });

  it("moves the read of a slot that the loop does not write", () => {
    expect(hoisted([TEST, whileLoop([], 80, [read(20, 1), write(20)])], 2).front).toEqual(["slot.read"]);
  });
});

describe("#9120 a read that fails for null", () => {
  const cond = [cellGet(30, 91), bin(31, "f64.lt", 90, 30)];

  it("moves from the condition, which always runs", () => {
    expect(hoisted([whileLoop(cond, 31, [])]).front).toEqual(["refcell.get", "f64.lt"]);
  });

  it("moves from the body behind such a read of the same receiver", () => {
    expect(hoisted([whileLoop(cond, 31, [cellGet(32, 91), write(32)])]).front).toHaveLength(3);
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
  "a \`do … while\` that a jump leaves first": `let o = null;
    export function run() { let n = 1; do { if (n === 1) break; n += o.x; } while (n < 9); return n; }`,
};

describe.each(["standalone", "linear"] as const)("#9120 programs on %s", (target) => {
  it.each(Object.entries(PROGRAMS))("answers what the JS engine does for %s", async (_, source) => {
    expect((await runAll(source, ["run"], target)).values).toEqual([expected(source)]);
  });
});
