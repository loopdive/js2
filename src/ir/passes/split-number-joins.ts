// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irValueTypes } from "../analysis/value-types.js";
import {
  collectTerminatorUses,
  directUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrValueId,
} from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
import { renameInstrOperands } from "./inline-small.js";
import { isPlainCarrier } from "./project-conversion.js";

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

type Side = "then" | "else";
/** An `if` whose arm at `side` boxes `number`. */
interface Join {
  readonly instr: IrInstrIf;
  readonly side: Side;
  readonly number: IrValueId;
}
/** What stands for a join: `raw` holds the number where the arm that boxes ran, `rest` the value where the other did. */
interface Halves extends Join {
  readonly raw: IrValueId;
  readonly rest: IrValueId;
}

/** The value a number test or an unbox reads. */
const testedBy = (instr: IrInstr): IrValueId | undefined =>
  instr.kind === "intrinsic" && !instr.provider && ["js.value.is_number", "js.number.unbox"].includes(instr.id)
    ? instr.args[0]
    : undefined;

function forEachRoot(fn: IrFunction, visit: (instr: IrInstr) => void): void {
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, visit);
}

function numberJoins(fn: IrFunction): Map<IrValueId, Join> {
  const joins = new Map<IrValueId, Join>();
  const numbers = new Map<IrValueId, IrValueId>();
  const ifs: IrInstrIf[] = [];
  forEachRoot(fn, (instr) => {
    if (instr.kind === "intrinsic" && instr.id === "js.number.box" && !instr.provider)
      numbers.set(instr.result!, instr.args[0]!);
    // A labeled exit must stay the last instruction of its arm.
    if (instr.kind === "if" && ![instr.then, instr.else].some((arm) => arm.at(-1)?.kind === "br.label"))
      ifs.push(instr);
  });
  if (numbers.size === 0) return joins;
  const types = irValueTypes(fn);
  for (const instr of ifs) {
    const side = (["then", "else"] as const).find((at) => numbers.has(instr[`${at}Value`]));
    if (side === undefined || instr.alloc !== undefined) continue;
    const other = instr[side === "then" ? "elseValue" : "thenValue"];
    if (![instr.result!, other].every((value) => isPlainCarrier(types.get(value)))) continue;
    joins.set(instr.result!, { instr, side, number: numbers.get(instr[`${side}Value`])! });
  }
  return joins;
}

/**
 * Leaves of `joins` those that a number test or an unbox reads, and that every other instruction reads only where such a
 * test failed: there alone the number needs its box.
 */
function keepTested(fn: IrFunction, joins: Map<IrValueId, Join>): void {
  /** The joins a condition tests, itself or as part of a conjunction. */
  const testsOf = new Map<IrValueId, readonly IrValueId[]>();
  const tested = new Set<IrValueId>();
  const failed: IrValueId[] = [];
  const use = (value: IrValueId) => {
    if (!failed.includes(value)) joins.delete(value);
  };
  const visit = (ops: readonly IrInstr[]): void => {
    for (const instr of ops) {
      const value = testedBy(instr);
      if (value !== undefined) {
        if (joins.has(value)) tested.add(value);
        testsOf.set(instr.result!, [value]);
        continue;
      }
      if (instr.kind === "binary" && instr.op === "i32.and")
        testsOf.set(instr.result!, [...(testsOf.get(instr.lhs) ?? []), ...(testsOf.get(instr.rhs) ?? [])]);
      if (instr.kind !== "if" && instr.kind !== "if.stmt") {
        directUses(instr).forEach(use);
        forEachNestedBuffer(instr, visit);
        continue;
      }
      visit(instr.then);
      if (instr.kind === "if") use(instr.thenValue);
      const depth = failed.length;
      failed.push(...(testsOf.get(instr.cond) ?? []));
      visit(instr.else);
      if (instr.kind === "if") use(instr.elseValue);
      failed.length = depth;
    }
  };
  for (const block of fn.blocks) {
    visit(block.instrs);
    collectTerminatorUses(block).forEach(use);
  }
  for (const value of joins.keys()) if (!tested.has(value)) joins.delete(value);
}

/**
 * (#9048) A computation with an unknown operand is an `if`: the sum of two numbers, boxed, or what the general addition
 * answers. The next operation tests that value for a number and unboxes it. Here such an `if` becomes two with its
 * condition, one for the number and one for the other value, so a chain of operations makes no box on its way.
 */
export function splitNumberJoins(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const joins = numberJoins(fn);
  if (joins.size > 0) keepTested(fn, joins);
  if (joins.size === 0) return fn;
  let { valueCount } = fn;
  const fresh = () => valueCount++ as IrValueId;
  const halves = new Map<IrValueId, Halves>();
  /** `boxed` where the arm of `join` that boxes ran, else `other`, into `result`. */
  const choose = (
    { instr, side }: Join,
    [boxed, number]: readonly [readonly IrInstr[], IrValueId],
    [other, value]: readonly [readonly IrInstr[], IrValueId],
    result: IrValueId,
    resultType: IrType,
  ): IrInstr => {
    const arms =
      side === "then"
        ? { then: boxed, thenValue: number, else: other, elseValue: value }
        : { then: other, thenValue: value, else: boxed, elseValue: number };
    return { kind: "if", cond: instr.cond, ...arms, result, resultType };
  };
  const split = (join: Join, whole: IrInstrIf): IrInstr[] => {
    const { side, number } = join;
    const half: Halves = { ...join, raw: fresh(), rest: fresh() };
    halves.set(join.instr.result!, half);
    const [zero, none] = [fresh(), fresh()];
    const type = whole.resultType!;
    const other = side === "then" ? "else" : "then";
    return [
      choose(
        join,
        [whole[side], number],
        [[{ kind: "const", value: { kind: "f64", value: 0 }, result: zero, resultType: F64 }], zero],
        half.raw,
        F64,
      ),
      choose(
        join,
        [[{ kind: "const", value: { kind: "null", ty: type }, result: none, resultType: type }], none],
        [whole[other], whole[`${other}Value`]],
        half.rest,
        type,
      ),
    ];
  };
  /** What a number test or an unbox of a split join is. */
  const ofHalves = (instr: IrInstr, half: Halves): IrInstr => {
    const answer = fresh();
    const { result, resultType } = instr;
    const other: [IrInstr[], IrValueId] = [[{ ...instr, args: [half.rest], result: answer } as IrInstr], answer];
    if (instr.kind === "intrinsic" && instr.id === "js.number.unbox")
      return choose(half, [[], half.raw], other, result!, resultType!);
    const yes = fresh();
    const one: IrInstr = { kind: "const", value: { kind: "i32", value: 1 }, result: yes, resultType: I32 };
    return choose(half, [[one], yes], other, result!, resultType!);
  };
  /** Boxes the numbers of the split joins among `values` again, and names what they are then. */
  const boxed = (values: readonly IrValueId[], out: IrInstr[]): Map<IrValueId, IrValueId> => {
    const names = new Map<IrValueId, IrValueId>();
    for (const value of new Set(values)) {
      const half = halves.get(value);
      if (half === undefined) continue;
      const [box, whole] = [fresh(), fresh()];
      const type = half.instr.resultType!;
      const make: IrInstr = {
        kind: "intrinsic",
        id: "js.number.box",
        version: 1,
        args: [half.raw],
        result: box,
        resultType: type,
      };
      out.push(choose(half, [[make], box], [[], half.rest], whole, type));
      names.set(value, whole);
    }
    return names;
  };
  const rewrite = (ops: readonly IrInstr[]): IrInstr[] => {
    const out: IrInstr[] = [];
    for (const instr of ops) {
      const value = testedBy(instr);
      const half = value === undefined ? undefined : halves.get(value);
      if (half !== undefined) {
        out.push(ofHalves(instr, half));
      } else if (instr.kind === "if") {
        const arm = (side: Side) => {
          const body = rewrite(instr[side]);
          const end = instr[`${side}Value`];
          return [body, boxed([end], body).get(end) ?? end] as const;
        };
        const [[then, thenValue], [otherwise, elseValue]] = [arm("then"), arm("else")];
        const whole = { ...instr, then, thenValue, else: otherwise, elseValue };
        const join = joins.get(instr.result!);
        out.push(...(join ? split(join, whole) : [whole]));
      } else {
        const names = boxed(directUses(instr), out);
        const inner = mapNestedBuffers(instr, rewrite);
        out.push(names.size > 0 ? renameInstrOperands(inner, names) : inner);
      }
    }
    return out;
  };
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: rewrite(block.instrs) }));
  return { ...fn, valueCount, blocks };
}
