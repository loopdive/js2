// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9053) Loops with parameters: the pass that turns number slots into them, the verifier, and what programs answer. */
import { describe, expect, it } from "vitest";
import {
  asValueId,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrLoopParam,
  type IrInstrWhileLoop,
  type IrLabelId,
} from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { slotsToValues } from "../src/ir/passes/slots-to-values.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";
import { BOOL, F64, bin, fn, forLoop, ifStmt, inTry, jump, num, read, whileLoop, write } from "./helpers/slot-ir.js";

type Loop = IrInstrWhileLoop | IrInstrForLoop;

const errorsOf = (f: IrFunction): string[] => verifyIrFunction(f).map(({ message }) => message);

function instrsOf(f: IrFunction): IrInstr[] {
  const found: IrInstr[] = [];
  for (const { instrs } of f.blocks) for (const instr of instrs) forEachInstrDeep(instr, (inner) => found.push(inner));
  return found;
}

const isLoop = (instr: IrInstr): instr is Loop => instr.kind === "while.loop" || instr.kind === "for.loop";

/** The pass on `f`, which has to stay valid. */
function rewritten(f: IrFunction): { f: IrFunction; loops: Loop[]; slotAccesses: number } {
  const result = slotsToValues(f);
  expect(errorsOf(result)).toEqual([]);
  const instrs = instrsOf(result);
  return {
    f: result,
    loops: instrs.filter(isLoop),
    slotAccesses: instrs.filter(({ kind }) => kind === "slot.read" || kind === "slot.write").length,
  };
}

/** `s = 0; while (s < 9) { … }` with `body`, which has the value of `s` in 20. */
const counted = (body: IrInstr[], after: IrInstr[] = []): IrFunction =>
  fn([num(1, 0), write(1), whileLoop([read(2), num(3, 9), bin(4, "f64.lt", 2, 3)], 4, [read(20), ...body]), ...after]);

/** Defines the condition 80. */
const TEST = bin(80, "f64.lt", 90, 90);

const STEP = [num(21, 1), bin(22, "f64.add", 20, 21), write(22)];

describe("#9053 slots to values", () => {
  it("gives a loop the value before it and the value at the end of a pass", () => {
    const { f, loops, slotAccesses } = rewritten(counted(STEP, [read(30), bin(31, "f64.add", 30, 90)]));
    const [loop] = loops;
    expect(loop).toMatchObject({ inits: [1], nexts: [22], params: [{ name: "s0", resultType: F64 }] });
    const param = loop!.params![0]!.result;
    expect(loop!.cond.at(-1)).toMatchObject({ lhs: param });
    // The parameter has its last value behind the loop.
    expect(f.blocks[0]!.instrs.at(-1)).toMatchObject({ lhs: param });
    expect(slotAccesses).toBe(0);
    expect(f.slots).toBeUndefined();
  });

  it("takes the value that a write or an outer loop gave, where no loop between changes it", () => {
    const inner = { ...whileLoop([], 80, [read(41, 1), bin(42, "f64.add", 41, 20), write(42, 1)]) };
    const outer = counted([{ ...inner, loopLabel: 1 as IrLabelId } as IrInstr, ...STEP]);
    const [block] = outer.blocks;
    const f = fn([TEST, num(50, 0), write(50, 1), ...block!.instrs], 2);
    const { loops } = rewritten(f);
    expect(loops.map(({ params }) => params!.map(({ name }) => name))).toEqual([["s0", "s1"], ["s1"]]);
    const [outerLoop, innerLoop] = loops;
    expect(innerLoop!.inits).toEqual([outerLoop!.params![1]!.result]);
    expect(outerLoop!.nexts![1]).toBe(innerLoop!.params![0]!.result);
  });

  it("gives no parameter to a loop that writes back what the slot holds", () => {
    const { loops, slotAccesses } = rewritten(counted([write(20)]));
    expect(loops[0]!.params).toBeUndefined();
    expect(loops[0]!.cond.at(-1)).toMatchObject({ lhs: 1 });
    expect(slotAccesses).toBe(0);
  });

  it("carries two values that change places", () => {
    const f = fn(
      [
        TEST,
        num(1, 0),
        write(1),
        num(2, 1),
        write(2, 1),
        whileLoop([], 80, [read(3), read(4, 1), write(4), write(3, 1)]),
        read(5),
        read(6, 1),
        bin(7, "f64.sub", 5, 6),
      ],
      2,
    );
    const [first, second] = rewritten(f).loops[0]!.params!.map(({ result }) => result);
    expect(rewritten(f).loops[0]!.nexts).toEqual([second, first]);
  });

  it("adds to the parameters that a loop has", () => {
    const carried = { kind: "loop.param", name: "p", result: asValueId(70), resultType: F64 } as const;
    const lists = { params: [carried], inits: [asValueId(1)], nexts: [asValueId(20)] };
    const [block] = counted(STEP).blocks;
    const instrs = block!.instrs.map((instr) => (isLoop(instr) ? { ...instr, ...lists } : instr));
    const [loop] = rewritten(fn(instrs)).loops;
    expect(loop!.params!.map(({ name }) => name)).toEqual(["p", "s0"]);
    expect(loop!.nexts).toEqual([loop!.params![1]!.result, 22]);
  });

  it("follows ten thousand copies", () => {
    const copies = Array.from({ length: 10_000 }, (_, i) => [read(100 + i, i % 2), write(100 + i, (i + 1) % 2)]).flat();
    const f = fn([num(1, 0), write(1), ...copies, read(99), bin(98, "f64.add", 99, 99)], 2);
    expect(rewritten({ ...f, valueCount: 20_000 }).f.blocks[0]!.instrs.at(-1)).toMatchObject({ lhs: 1 });
  });

  it("reads in the condition of a `do … while` what its body defines", () => {
    const f = fn([
      num(1, 0),
      write(1),
      whileLoop([read(5), num(6, 9), bin(7, "f64.lt", 5, 6)], 7, [read(20), ...STEP], true),
    ]);
    expect(rewritten(f).loops[0]).toMatchObject({ postCond: true, inits: [1], nexts: [22] });
  });

  it.each<[string, IrFunction]>([
    ["a loop that a `continue` leaves with another value", counted([ifStmt(80, [jump("continue")]), ...STEP])],
    ["a read that sees no write", fn([read(1)])],
    [
      "a read after a `try` that may have written",
      fn([num(1, 5), write(1), ...inTry([num(2, 6), write(2)], []), read(3)]),
    ],
    [
      "a slot of a boolean at one place and of an integer at another one",
      fn([{ ...num(1, 0), resultType: BOOL }, write(1), num(2, 5), write(2), read(3)]),
    ],
  ])("leaves %s as it is", (_, f) => {
    expect(slotsToValues(f)).toBe(f);
  });

  it("gives a read behind a `try` whose handler leaves the value from inside", () => {
    const leaving = { kind: "early.return", value: null, result: null, resultType: null } as IrInstr;
    const f = fn([num(1, 5), write(1), ...inTry([num(2, 6), write(2)], [leaving]), read(3), bin(4, "f64.add", 3, 3)]);
    expect(rewritten(f).f.blocks[0]!.instrs.at(-1)).toMatchObject({ lhs: 2 });
  });

  it("keeps the slots of a function with one that stays", () => {
    const joined = [num(60, 5), write(60, 1), ...inTry([num(61, 6), write(61, 1)], []), read(62, 1)];
    const [block] = counted(STEP).blocks;
    const { f, slotAccesses } = rewritten(fn([...block!.instrs, ...joined], 2));
    expect(f.slots).toHaveLength(2);
    expect(slotAccesses).toBe(3);
  });
});

describe("#9053 the verifier on loop parameters", () => {
  const param = (id: number): IrInstrLoopParam => ({
    kind: "loop.param",
    name: "p",
    result: asValueId(id),
    resultType: F64,
  });
  const carrying = (fields: Partial<Loop>, body: IrInstr[] = [], after: IrInstr[] = []): string[] =>
    errorsOf(
      fn([
        num(1, 0),
        { ...forLoop([bin(3, "f64.lt", 1, 1)], 3, body, []), params: [param(2)], ...fields } as IrInstr,
        ...after,
      ]),
    );
  const values = (...ids: number[]) => ids.map(asValueId);

  it("accepts a parameter that its body and the code behind the loop read", () => {
    const next = bin(4, "f64.add", 2, 1);
    expect(carrying({ inits: values(1), nexts: values(4) }, [next], [bin(5, "f64.add", 2, 1)])).toEqual([]);
  });

  it.each<[string, Partial<Loop>, RegExp]>([
    ["a missing next value", { inits: values(1), nexts: [] }, /1 parameters, 1 inits and 0 nexts/],
    ["an entry value of another type", { inits: values(1), nexts: values(3) }, /carried as another type/],
    ["a next value without a definition", { inits: values(1), nexts: values(70) }, /value 70 before def/],
    ["its own parameter as an entry value", { inits: values(2), nexts: values(1) }, /value 2 before def/],
  ])("refuses %s", (_, fields, message) => {
    expect(carrying(fields)).toContainEqual(expect.stringMatching(message));
  });

  it("refuses a parameter outside of a loop", () => {
    expect(errorsOf(fn([param(1)]))).toContainEqual(expect.stringMatching(/not in the parameters of a loop/));
  });
});

const PROGRAMS: Readonly<Record<string, string>> = {
  swap: "let a = 0; let b = 1; for (let i = 0; i < 20; i++) { const t = a + b; a = b; b = t; } return a * 100000 + b;",
  rotate:
    "let a = 1; let b = 2; let c = 3; let i = 0; while (i++ < 7) { const t = a; a = b; b = c; c = t; } return a * 100 + b * 10 + c;",
  continueInWhile:
    "let s = 0; let i = 0; while (i < 9) { i = i + 1; if (i === 4) continue; if (i === 8) break; s = s * 3 + i; } return s;",
  continueInFor:
    "let s = 0; let last = 0; for (let i = 0; i < 9; i++) { last = i * 0.5; if (i === 4) continue; s = s + last; } return s + last;",
  continueInDo: "let s = 0; let i = 0; do { i++; if (i & 1) continue; s += i; } while (i < 9); return s * 100 + i;",
  doReadsBody: "let n = 5; let x = 0; do { x = n * 0.5; n = n - 1; } while (x > 1); return n * 10 + x;",
  outerLabel:
    "let s = 0; outer: for (let i = 0; i < 6; i++) { for (let j = 0; j < 6; j++) { if (j === 3) continue outer; if (i === 4) break outer; s = s * 2 + j; } } return s;",
  nested:
    "let s = 0; for (let i = 0; i < 5; i++) { let r = 0; for (let j = 0; j <= i; j++) r = r * 2 + j; s = s + r; } return s;",
  neverRuns: "let s = 7; let k = 1; for (let i = 5; i < 5; i++) { s = i; k = s; } return s * 10 + k;",
  assignedInCondition: "let x = 40; let y = 0; while ((y = x / 2) > 3) x = y; return x * 100 + y;",
  assignedBeforeAnd:
    "let x = 40; let y = 0; let i = 0; while ((y = x / 2) > 3 && i++ < 9) x = y; return x * 1000 + y * 100 + i;",
  // `x * 3` is behind an `if` whose other arm always leaves, and what `d` holds decides that `if` (#9053).
  decidedByAValue:
    "let d = 1; d = 0.5; let x = 1; let p = 0; for (let i = 0; i < 3; i++) { p += i; if (d > 0.7) { x = p * 3; } else { if (p > 100) { break; } else { continue; } } p += x; } return p;",
  negativeZero: "let z = 0; for (let i = 0; i < 3; i++) z = -z; return 1 / z;",
  returnInside: "let s = 1; for (let i = 0; i < 100; i++) { s = s * 1.5; if (s > 20) return s + i; } return -1;",
};

describe("#9053 programs", () => {
  // What was a store to the slot in every step is one expression of three thousand sums.
  const longRow = `let s = 0; ${"s = s + 0.5;".repeat(3000)} return s;`;
  const source = Object.entries({ ...PROGRAMS, longRow })
    .map(([name, body]) => `export function ${name}() { ${body} }`)
    .join("\n");
  const names = [...Object.keys(PROGRAMS), "longRow"];
  it.each(["standalone", "linear"] as const)("answer what the JS engine does on %s", async (target) => {
    const { values } = await runAll(source, names, target);
    expect(values).toEqual(names.map((name) => expected(source, name)));
  });
});
