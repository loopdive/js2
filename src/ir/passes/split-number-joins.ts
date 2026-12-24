// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irValueTypes } from "../analysis/value-types.js";
import {
  collectTerminatorUses,
  directUses,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIntrinsic,
  type IrValueId,
} from "../core/nodes.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import { irVal, type IrType } from "../core/types.js";
import { renameDirectOperands } from "./inline-small.js";
import { endsInLabeledExit, isPlainCarrier } from "./project-conversion.js";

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

/** A number test or an unbox. */
const isNumberReader = (instr: IrInstr): instr is IrInstrIntrinsic =>
  instr.kind === "intrinsic" && !instr.provider && ["js.value.is_number", "js.number.unbox"].includes(instr.id);

function numberJoins(fn: IrFunction): Map<IrValueId, Join> {
  const joins = new Map<IrValueId, Join>();
  const numbers = new Map<IrValueId, IrValueId>();
  const ifs: IrInstrIf[] = [];
  forEachBodyInstruction(fn, (instr) => {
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
 * test failed: there alone the number needs its box. It gets one per use, so a use in a loop that the join is not in keeps
 * the join whole.
 */
function keepTested(fn: IrFunction, joins: Map<IrValueId, Join>): void {
  /** The joins a condition tests, itself or as part of a conjunction. */
  const testsOf = new Map<IrValueId, readonly IrValueId[]>();
  const tested = new Set<IrValueId>();
  const failed: IrValueId[] = [];
  /** The block, loop or other region that arms alone lead up to, here and at each join. */
  let region: object = {};
  const homes = new Map<IrValueId, object>();
  const use = (value: IrValueId) => {
    if (!failed.includes(value) || homes.get(value) !== region) joins.delete(value);
  };
  const visitRegion = (ops: readonly IrInstr[]): void => {
    const outer = region;
    region = {};
    visit(ops);
    region = outer;
  };
  const visit = (ops: readonly IrInstr[]): void => {
    for (const instr of ops) {
      if (isNumberReader(instr)) {
        const value = instr.args[0]!;
        if (joins.has(value)) tested.add(value);
        testsOf.set(instr.result!, [value]);
        continue;
      }
      if (instr.kind === "binary" && instr.op === "i32.and")
        testsOf.set(instr.result!, [...(testsOf.get(instr.lhs) ?? []), ...(testsOf.get(instr.rhs) ?? [])]);
      if (instr.kind !== "if" && instr.kind !== "if.stmt") {
        directUses(instr).forEach(use);
        forEachNestedBuffer(instr, visitRegion);
        continue;
      }
      visit(instr.then);
      if (instr.kind === "if") use(instr.thenValue);
      const depth = failed.length;
      failed.push(...(testsOf.get(instr.cond) ?? []));
      visit(instr.else);
      if (instr.kind === "if") use(instr.elseValue);
      failed.length = depth;
      if (instr.kind === "if") homes.set(instr.result!, region);
    }
  };
  for (const block of fn.blocks) {
    visitRegion(block.instrs);
    collectTerminatorUses(block).forEach(use);
  }
  for (const value of joins.keys()) if (!tested.has(value)) joins.delete(value);
}

type Arm = readonly [instrs: readonly IrInstr[], value: IrValueId];
type Where = Pick<IrInstr, "site">;

/** Rewrites the instruction lists of a function whose `joins` are split. */
class JoinSplitter {
  readonly #joins: ReadonlyMap<IrValueId, Join>;
  readonly #halves = new Map<IrValueId, Halves>();
  valueCount: number;

  constructor(joins: ReadonlyMap<IrValueId, Join>, valueCount: number) {
    this.#joins = joins;
    this.valueCount = valueCount;
  }

  #fresh(): IrValueId {
    return this.valueCount++ as IrValueId;
  }

  #constant(value: IrConst, resultType: IrType, { site }: Where): Arm {
    const result = this.#fresh();
    return [[{ kind: "const", value, result, resultType, site }], result];
  }

  /** `boxed` where the arm of `join` that boxes ran, else `other`, into `result`. */
  #choose(
    { instr, side }: Join,
    boxed: Arm,
    other: Arm,
    into: Pick<IrInstr, "result" | "resultType" | "site">,
  ): IrInstr {
    const [[then, thenValue], [otherwise, elseValue]] = side === "then" ? [boxed, other] : [other, boxed];
    const { result, resultType, site } = into;
    return { kind: "if", cond: instr.cond, then, thenValue, else: otherwise, elseValue, result, resultType, site };
  }

  /** The two that stand for `join`, whose arms are those of `whole`. */
  #split(join: Join, whole: IrInstrIf): IrInstr[] {
    const half: Halves = { ...join, raw: this.#fresh(), rest: this.#fresh() };
    this.#halves.set(whole.result!, half);
    const type = whole.resultType!;
    const other: Arm = join.side === "then" ? [whole.else, whole.elseValue] : [whole.then, whole.thenValue];
    const zero = this.#constant({ kind: "f64", value: 0 }, F64, whole);
    const none = this.#constant({ kind: "null", ty: type }, type, whole);
    return [
      this.#choose(join, [whole[join.side], join.number], zero, { ...whole, result: half.raw, resultType: F64 }),
      this.#choose(join, none, other, { ...whole, result: half.rest }),
    ];
  }

  /** What `instr`, the number test or the unbox of a split join, is. */
  #ofHalves(instr: IrInstrIntrinsic, half: Halves): IrInstr {
    const answer = this.#fresh();
    const boxed: Arm =
      instr.id === "js.number.unbox" ? [[], half.raw] : this.#constant({ kind: "i32", value: 1 }, I32, instr);
    return this.#choose(half, boxed, [[{ ...instr, args: [half.rest], result: answer }], answer], instr);
  }

  /** Boxes the numbers of the split joins among `values` again, at the end of `out`, and names what they are then. */
  #boxed(values: readonly IrValueId[], out: IrInstr[]): Map<IrValueId, IrValueId> {
    const names = new Map<IrValueId, IrValueId>();
    for (const value of new Set(values)) {
      const half = this.#halves.get(value);
      if (half === undefined) continue;
      const { resultType, site } = half.instr;
      const [box, whole] = [this.#fresh(), this.#fresh()];
      const make = { id: "js.number.box", version: 1, args: [half.raw], result: box, resultType, site } as const;
      const boxed: Arm = [[{ kind: "intrinsic", ...make }], box];
      out.push(this.#choose(half, boxed, [[], half.rest], { result: whole, resultType, site }));
      names.set(value, whole);
    }
    return names;
  }

  #arm(ops: readonly IrInstr[], value: IrValueId): Arm {
    const body = this.rewrite(ops);
    return [body, this.#boxed([value], body).get(value) ?? value];
  }

  rewrite(ops: readonly IrInstr[]): IrInstr[] {
    const out: IrInstr[] = [];
    for (const instr of ops) {
      const half = isNumberReader(instr) ? this.#halves.get(instr.args[0]!) : undefined;
      if (half !== undefined) {
        out.push(this.#ofHalves(instr as IrInstrIntrinsic, half));
      } else if (instr.kind === "if") {
        const [then, thenValue] = this.#arm(instr.then, instr.thenValue);
        const [otherwise, elseValue] = this.#arm(instr.else, instr.elseValue);
        const whole = { ...instr, then, thenValue, else: otherwise, elseValue };
        const join = this.#joins.get(instr.result!);
        out.push(...(join ? this.#split(join, whole) : [whole]));
      } else {
        const names = this.#boxed(directUses(instr), out);
        out.push(mapNestedBuffers(renameDirectOperands(instr, names), (nested) => this.rewrite(nested)));
      }
    }
    return out;
  }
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
  const splitter = new JoinSplitter(joins, fn.valueCount);
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: splitter.rewrite(block.instrs) }));
  return { ...fn, valueCount: splitter.valueCount, blocks };
}
