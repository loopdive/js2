// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7683 — the SSA view over slots, the counter proof built on it, and the pass
 * that stores a proven counter as `i32`.
 *
 * Three layers, three groups. The view and the proof are tested on hand-built
 * IR, so each case isolates one control-flow shape or one proof obligation.
 * The pass is tested end to end on the Prepared standalone path against the
 * same function evaluated as JavaScript.
 */
import { describe, expect, it } from "vitest";
import { slotSsaOf, type SlotDef } from "../src/ir/analysis/slot-ssa.js";
import {
  asBlockId,
  asValueId,
  forEachInstrDeep,
  irVal,
  verifyIrFunction,
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
} from "../src/ir/index.js";
import { ProgramRanges } from "../src/ir/analysis/program-ranges.js";
import { narrowIntegers } from "../src/ir/passes/narrow-integers.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const irIdentities = createTestIrFunctionIdentityFactory("issue-7683");
const F64 = irVal({ kind: "f64" });
const BOOL = irVal({ kind: "i32" });
const LOOP = 0 as IrLabelId;

const num = (id: number, value: number): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result: asValueId(id),
  resultType: F64,
});
const read = (id: number, slotIndex = 0): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  result: asValueId(id),
  resultType: F64,
});
const write = (value: number, slotIndex = 0): IrInstr => ({
  kind: "slot.write",
  slotIndex,
  value: asValueId(value),
  result: null,
  resultType: null,
});
const bin = (id: number, op: IrBinop, lhs: number, rhs: number): IrInstr => ({
  kind: "binary",
  op,
  lhs: asValueId(lhs),
  rhs: asValueId(rhs),
  result: asValueId(id),
  resultType: op === "f64.add" || op === "f64.sub" ? F64 : BOOL,
});
const ifStmt = (cond: number, then: IrInstr[], otherwise: IrInstr[] = []): IrInstr => ({
  kind: "if.stmt",
  cond: asValueId(cond),
  then,
  else: otherwise,
  result: null,
  resultType: null,
});
const jump = (mode: "break" | "continue"): IrInstr => ({
  kind: "br.label",
  label: LOOP,
  mode,
  result: null,
  resultType: null,
});
const whileLoop = (cond: IrInstr[], condValue: number, body: IrInstr[], postCond = false): IrInstr => ({
  kind: "while.loop",
  cond,
  condValue: asValueId(condValue),
  body,
  postCond,
  loopLabel: LOOP,
  result: null,
  resultType: null,
});
const forLoop = (cond: IrInstr[], condValue: number, body: IrInstr[], update: IrInstr[]): IrInstr => ({
  kind: "for.loop",
  cond,
  condValue: asValueId(condValue),
  body,
  update,
  loopLabel: LOOP,
  result: null,
  resultType: null,
});

const inTry = (body: IrInstr[]): IrInstr[] => [{ kind: "try", body, result: null, resultType: null } as IrInstr];
/** A `switch` that keeps its discriminant in `discSlot`. */
const switchOn = (discSlot: number, body: IrInstr[]): IrInstr =>
  ({
    kind: "switch",
    disc: asValueId(90),
    discSlot,
    tests: [null],
    bodies: [body],
    breakLabel: 7 as IrLabelId,
    result: null,
    resultType: null,
  }) as IrInstr;

function fn(instrs: IrInstr[], slotCount = 1): IrFunction {
  return {
    ...irIdentities.next("f"),
    params: [{ value: asValueId(90), type: F64, name: "n" }],
    resultTypes: [],
    slots: Array.from({ length: slotCount }, (_, index) => ({ index, name: `s${index}`, type: { kind: "f64" } })),
    blocks: [
      { id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs, terminator: { kind: "return", values: [] } },
    ],
    exported: false,
    valueCount: 100,
  } as IrFunction;
}

const reaching = (f: IrFunction, readId: number): SlotDef => slotSsaOf(f)!.reaching.get(asValueId(readId))!;

/** Leaves of a definition, through merges; a loop-header merge is named by its loop kind. */
function leaves(def: SlotDef, seen = new Set<SlotDef>()): string[] {
  if (seen.has(def)) return [];
  seen.add(def);
  if (def.kind === "write") return [`write:${def.write.value}`];
  if (def.kind !== "merge") return [def.kind];
  return [...new Set(def.inputs.flatMap((input) => leaves(input, seen)))].sort();
}

describe("#7683 SSA view over slots", () => {
  it("a read after a write sees that write, and a read before any write sees the entry default", () => {
    const f = fn([read(1), num(2, 5), write(2), read(3)]);
    expect(reaching(f, 1)).toEqual({ kind: "entry" });
    expect(leaves(reaching(f, 3))).toEqual(["write:2"]);
  });

  it("a branch that writes on one side merges the write with what came before", () => {
    const f = fn([num(1, 5), ifStmt(90, [write(1)]), read(2)]);
    const def = reaching(f, 2);
    expect(def.kind).toBe("merge");
    expect(leaves(def)).toEqual(["entry", "write:1"]);
  });

  it("a branch that ends in a jump does not reach the join", () => {
    const f = fn([
      num(1, 5),
      num(2, 6),
      whileLoop([], 90, [ifStmt(90, [write(1), jump("continue")]), write(2), read(3)]),
    ]);
    expect(leaves(reaching(f, 3))).toEqual(["write:2"]);
  });

  it("a read in a loop condition sees the header merge of the value before the loop and the value at the back edge", () => {
    const f = fn([num(1, 0), write(1), whileLoop([read(2)], 90, [num(3, 7), write(3)])]);
    const def = reaching(f, 2);
    expect(def).toMatchObject({ kind: "merge", loop: { kind: "while.loop" } });
    expect(leaves(def)).toEqual(["write:1", "write:3"]);
  });

  it("a slot the loop does not write keeps its definition through the loop", () => {
    const f = fn([num(1, 0), write(1, 1), whileLoop([read(2, 1)], 90, [num(3, 7), write(3, 0)])], 2);
    expect(leaves(reaching(f, 2))).toEqual(["write:1"]);
    expect(reaching(f, 2).kind).toBe("write");
  });

  it("`continue` in a for loop reaches the update, `break` reaches the code after the loop", () => {
    const f = fn([
      num(1, 0),
      num(2, 1),
      num(3, 2),
      forLoop(
        [],
        90,
        [write(1), ifStmt(90, [jump("continue")]), write(2), ifStmt(90, [jump("break")]), write(3)],
        [read(4)],
      ),
      read(5),
    ]);
    expect(leaves(reaching(f, 4))).toEqual(["write:1", "write:3"]);
    // The loop may not run (entry), exit at its condition after either back edge, or leave through the break.
    expect(leaves(reaching(f, 5))).toEqual(["entry", "write:1", "write:2", "write:3"]);
  });

  it("a post-test loop runs its body before its condition", () => {
    const f = fn([whileLoop([read(1)], 90, [num(2, 7), write(2)], true)]);
    expect(leaves(reaching(f, 1))).toEqual(["write:2"]);
  });

  it("a slot written inside an unmodelled instruction reads as unknown, inside and after", () => {
    const tryInstr = { kind: "try", body: [num(1, 5), write(1), read(2)], result: null, resultType: null } as IrInstr;
    const f = fn([tryInstr, read(3)]);
    expect(reaching(f, 2)).toEqual({ kind: "unknown" });
    expect(reaching(f, 3)).toEqual({ kind: "unknown" });
  });

  it("an inner loop has its own header merge, fed by the outer one", () => {
    const inner = whileLoop([read(2)], 90, [num(3, 7), write(3)]);
    const outer = { ...whileLoop([read(1)], 90, [inner]), loopLabel: 1 as IrLabelId } as IrInstr;
    const f = fn([outer]);
    const view = slotSsaOf(f)!.reaching;
    const outerDef = view.get(asValueId(1))!;
    const innerDef = view.get(asValueId(2))!;
    expect(outerDef.kind === "merge" && outerDef.loop).toBe(outer);
    expect(innerDef.kind === "merge" && innerDef.loop).toBe(inner);
    expect(innerDef.kind === "merge" && innerDef.inputs[0]).toBe(outerDef);
  });

  it("a break out of a labeled block reaches the code after it, and code after a return is unreachable", () => {
    const labeled = {
      kind: "labeled.block",
      label: LOOP,
      body: [num(1, 5), write(1), ifStmt(90, [jump("break")]), num(2, 6), write(2)],
      result: null,
      resultType: null,
    } as IrInstr;
    const returned = { kind: "early.return", value: null, result: null, resultType: null } as IrInstr;
    const f = fn([labeled, read(3), returned, read(4)]);
    expect(leaves(reaching(f, 3))).toEqual(["write:1", "write:2"]);
    expect(reaching(f, 4)).toEqual({ kind: "unknown" });
  });

  it("a jump out of an unmodelled instruction carries unknown for what that instruction writes", () => {
    const f = fn([whileLoop([], 90, inTry([num(1, 5), write(1), jump("break")])), read(2)]);
    expect(leaves(reaching(f, 2))).toContain("unknown");
  });

  it("a slot an instruction keeps its own state in reads as unknown", () => {
    expect(reaching(fn([switchOn(0, [read(1)])]), 1)).toEqual({ kind: "unknown" });
  });

  it("a read in a later block sees the writes of every block that branches to it (#8891)", () => {
    const f = fn([num(1, 5), write(1)]);
    const to = (id: number) => ({ target: asBlockId(id), args: [] });
    const [entry] = f.blocks;
    const blocks = [
      { ...entry!, terminator: { kind: "br_if", condition: asValueId(90), ifTrue: to(1), ifFalse: to(2) } as const },
      {
        ...entry!,
        id: asBlockId(1),
        instrs: [num(2, 6), write(2)],
        terminator: { kind: "br", branch: to(2) } as const,
      },
      { ...entry!, id: asBlockId(2), instrs: [read(3)] },
    ];
    expect(leaves(reaching({ ...f, blocks }, 3))).toEqual(["write:1", "write:2"]);
  });

  it("gives no view for a function whose slot state it cannot see", () => {
    const raw = { kind: "raw.wasm", ops: [], stackDelta: 0, result: null, resultType: null } as unknown as IrInstr;
    expect(slotSsaOf(fn([raw]))).toBeUndefined();
    const back = { kind: "br", branch: { target: asBlockId(0), args: [] } } as const;
    const f = fn([]);
    expect(slotSsaOf({ ...f, blocks: [{ ...f.blocks[0]!, terminator: back }] })).toBeUndefined();
  });
});

interface LoopShape {
  readonly init?: number;
  readonly relation?: IrBinop;
  readonly bound?: number | "param";
  readonly step?: IrBinop;
  readonly delta?: number | "param";
  readonly postCond?: boolean;
  readonly after?: IrInstr[];
  /** Puts the bound on the left of the comparison. */
  readonly boundFirst?: boolean;
  readonly wrapStep?: (step: IrInstr[]) => IrInstr[];
}

/** `s0 = init; while (s0 <relation> bound) { s0 = s0 <step> delta }` followed by `after`. */
function counted(shape: LoopShape): IrFunction {
  const { init = 0, relation = "f64.lt", bound = 100, step = "f64.add", delta = 1, postCond = false } = shape;
  const boundId = bound === "param" ? 90 : 3;
  const deltaId = delta === "param" ? 90 : 6;
  const compare = shape.boundFirst ? bin(4, relation, boundId, 2) : bin(4, relation, 2, boundId);
  const stepInstrs = [read(5), ...(delta === "param" ? [] : [num(6, delta)]), bin(7, step, 5, deltaId), write(7)];
  return fn([
    num(1, init),
    write(1),
    whileLoop(
      [read(2), ...(bound === "param" ? [] : [num(3, bound)]), compare],
      4,
      shape.wrapStep ? shape.wrapStep(stepInstrs) : stepInstrs,
      postCond,
    ),
    ...(shape.after ?? []),
  ]);
}

/** `counted`, with the loop's bound replaced by a string length. */
function countedToLength(relation: IrBinop, delta: number): IrFunction {
  const f = counted({ relation, delta });
  const length = { kind: "string.len", value: asValueId(91), result: asValueId(3), resultType: F64 } as IrInstr;
  const instrs = f.blocks[0]!.instrs.map((instr) =>
    instr.kind === "while.loop"
      ? { ...instr, cond: instr.cond.map((nested) => (nested.result === length.result ? length : nested)) }
      : instr,
  );
  return { ...f, blocks: [{ ...f.blocks[0]!, instrs }] };
}

const narrowed = (f: IrFunction): IrFunction => narrowIntegers([f], new ProgramRanges([f]))[0]!;
const isCounter = (f: IrFunction): boolean => narrowed(f).slots![0]!.type.kind === "i32";

describe("#7683 counter proof", () => {
  it("proves an increasing and a decreasing counter with a constant bound", () => {
    expect(isCounter(counted({}))).toBe(true);
    expect(isCounter(counted({ relation: "f64.le", delta: 2 }))).toBe(true);
    expect(isCounter(counted({ init: 10, relation: "f64.ge", bound: 0, step: "f64.sub" }))).toBe(true);
    expect(isCounter(counted({ init: 10, relation: "f64.gt", bound: 0, delta: -3 }))).toBe(true);
  });

  it("reads the comparison from either side", () => {
    expect(isCounter(counted({ relation: "f64.gt", boundFirst: true }))).toBe(true);
    expect(isCounter(counted({ relation: "f64.lt", boundFirst: true }))).toBe(false);
  });

  it("accepts a length as the bound as long as the step stays a uint32", () => {
    expect(isCounter(countedToLength("f64.lt", 1))).toBe(true);
    expect(isCounter(countedToLength("f64.lt", 2))).toBe(true);
    expect(isCounter(countedToLength("f64.le", 1))).toBe(true);
    expect(isCounter(countedToLength("f64.lt", 2 ** 31))).toBe(true);
    expect(isCounter(countedToLength("f64.lt", 2 ** 32))).toBe(false);
  });

  it.each<[string, LoopShape]>([
    ["a fractional initial value", { init: 0.5 }],
    ["an initial -0", { init: -0 }],
    ["a step that is not a constant", { delta: "param" }],
    ["a fractional step", { delta: 0.5 }],
    ["a bound that is not proven", { bound: "param" }],
    ["a bound the step can cross", { relation: "f64.le", bound: 4294967295 }],
    ["a lower bound the step can cross", { init: 0, relation: "f64.ge", bound: -2147483648, step: "f64.sub" }],
    ["a step away from the bound", { relation: "f64.lt", step: "f64.sub" }],
    ["a condition that is not an ordering", { relation: "f64.ne" }],
    ["a step inside an instruction the view does not model", { wrapStep: inTry }],
    ["a sum that is neither an int32 nor a uint32", { init: -5, bound: 6, step: "f64.sub", delta: -2147483653 }],
    ["a slot another instruction keeps its state in", { after: [switchOn(0, [])] }],
    ["another write that is not a constant", { after: [write(90), read(20), bin(21, "f64.lt", 20, 20)] }],
  ])("refuses %s", (_name, shape) => {
    expect(isCounter(counted(shape))).toBe(false);
  });

  // (#8891, #8892) The range of every value decides, not the shape of the loop.
  it.each<[string, LoopShape]>([
    ["a zero step", { delta: 0 }],
    ["a post-test loop", { postCond: true }],
    ["a last step past int32, to a uint32", { relation: "f64.le", bound: 2147483647 }],
    ["a sum that is a uint32", { init: 5, bound: 6, step: "f64.sub", delta: -2147483648 }],
    [
      "a second step in the same iteration",
      { wrapStep: (step) => [...step, read(20), num(21, 1), bin(22, "f64.add", 20, 21), write(22)] },
    ],
    ["another write that nobody reads", { after: [write(90)] }],
  ])("proves %s", (_name, shape) => {
    expect(isCounter(counted(shape))).toBe(true);
  });

  it("proves a step of 2^31 that stays below it", () => {
    expect(isCounter(counted({ init: -5, bound: 0, step: "f64.sub", delta: -2147483648 }))).toBe(true);
  });

  it("proves a step after the loop, unless an outer loop repeats it", () => {
    const after = [read(10), num(11, 1), bin(12, "f64.add", 10, 11), write(12)];
    expect(isCounter(counted({ after }))).toBe(true);
    const [init, start, ...rest] = counted({ after }).blocks[0]!.instrs;
    expect(isCounter(fn([init!, start!, whileLoop([bin(30, "f64.lt", 90, 90)], 30, rest)]))).toBe(false);
  });

  it("the largest bound a unit step cannot cross is still proven", () => {
    expect(isCounter(counted({ relation: "f64.lt", bound: 2147483647 }))).toBe(true);
    expect(isCounter(counted({ relation: "f64.le", bound: 2147483646 }))).toBe(true);
  });
});

describe("#7683 narrowing pass on IR", () => {
  it("retypes the slot, steps in i32 and compares in i32, and the result verifies", () => {
    const after = narrowed(counted({}));
    expect(verifyIrFunction(after)).toEqual([]);
    expect(after.slots![0]!.type).toEqual({ kind: "i32" });
    // The verifier does not compare a slot access with the slot's type, so it is asserted here.
    const valueTypes = new Map<unknown, unknown>();
    const accesses: IrInstr[] = [];
    for (const instr of after.blocks[0]!.instrs) {
      forEachInstrDeep(instr, (nested) => {
        if (nested.result !== null) valueTypes.set(nested.result, nested.resultType);
        if (nested.kind === "slot.read" || nested.kind === "slot.write") accesses.push(nested);
      });
    }
    expect(accesses.length).toBe(4);
    for (const access of accesses) {
      expect(access.kind === "slot.read" ? access.resultType : valueTypes.get(access.value)).toEqual(BOOL);
    }
    const loop = after.blocks[0]!.instrs.find((instr) => instr.kind === "while.loop")!;
    const ops = (buffer: readonly IrInstr[]) => buffer.flatMap((instr) => (instr.kind === "binary" ? [instr.op] : []));
    expect(loop.kind === "while.loop" && ops(loop.cond)).toEqual(["i32.lt_s"]);
    expect(loop.kind === "while.loop" && ops(loop.body)).toContain("i32.add");
  });

  it("returns the same function when nothing is proven", () => {
    const f = counted({ bound: "param" });
    expect(narrowed(f)).toBe(f);
  });
});

async function runPrepared(source: string): Promise<{ result: unknown; wat: string }> {
  const compiled = await compile(source, {
    target: "standalone",
    fileName: "counter.ts",
    emitWat: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!compiled.success) throw new Error(compiled.errors.map((error) => error.message).join("\n"));
  const { instance } = await WebAssembly.instantiate(compiled.binary, {});
  return { result: (instance.exports.run as () => unknown)(), wat: compiled.wat };
}

describe("#7683 narrowing pass end to end (Prepared standalone)", () => {
  it.each<[string, string, number]>([
    ["`i = i + 1` under `<`", "let s = 0; for (let i = 0; i < 1000; i = i + 1) { s = s + i; } return s;", 499500],
    ["`i = i + 2` under `<=`", "let s = 0; for (let i = 1; i <= 99; i = i + 2) { s = s + i; } return s;", 2500],
    ["`i = i - 1` under `>=`", "let s = 0; for (let i = 10; i >= 0; i = i - 1) { s = s + i * i; } return s;", 385],
    [
      "a counter read after the loop and stepped in a while body with `continue`",
      "let s = 0; let i = 0; while (i < 50) { i = i + 1; if (i > 40) { continue; } s = s + i; } return s + i;",
      870,
    ],
    [
      "a counter used in a division",
      "let s = 0; for (let i = 1; i < 5; i = i + 1) { s = s + 1 / i; } return s;",
      1 + 1 / 2 + 1 / 3 + 1 / 4,
    ],
    [
      "a counter at the top of int32",
      "let s = 0; for (let i = 2147483640; i < 2147483647; i = i + 1) { s = s + 1; } return s;",
      7,
    ],
    [
      "a counter at the bottom of int32",
      "let s = 0; for (let i = -2147483640; i > -2147483648; i = i - 1) { s = s + 1; } return s;",
      8,
    ],
    [
      "a bound on the left and equality tests on the counter",
      "let s = 0; for (let i = 0; 10 > i; i = i + 1) { if (i === 3) { s = s + 100; } if (3 !== i) { s = s + 1; } } return s;",
      109,
    ],
    [
      "a string length as the bound",
      "const t: string = 'hello'; let s = 0; for (let i = 0; i < t.length; i = i + 1) { s = s + i; } return s;",
      10,
    ],
  ])("%s computes what JavaScript computes, with an i32 counter", async (_name, body, expected) => {
    const { result, wat } = await runPrepared(`export function run(): number { ${body} }`);
    expect(result).toBe(expected);
    expect(wat).toMatch(/\(local \$\$slot_i i32\)/);
  });

  it("leaves a counter with an unproven bound in f64", async () => {
    const { result, wat } = await runPrepared(`
      function count(n: number): number { let c = 0; for (let i = 0; i < n; i = i + 1) { c = c + 1; } return c; }
      export function run(): number { return count(7.5); }`);
    expect(result).toBe(8);
    expect(wat).toMatch(/\(local \$\$slot_i f64\)/);
  });
});
