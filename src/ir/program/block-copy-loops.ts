// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9450, ADR-0023 decision B) A loop that only copies elements, behind one try to copy them all at once:
 *
 *     if (n and offset hold Numbers && copied(to, from, offset, 0, i, n)) i = n; else { the loop as it was }
 *
 * The realm copies where both are typed arrays of one element type that hold every element the loop would touch, and the
 * loop would not read what it wrote. In every other case it changes nothing.
 */
import { copyLoopOf, sameNumberIn, numberOperationOf, type CopyLoop } from "../analysis/copy-loops.js";
import { isIrLoop, type IrLoop } from "../analysis/slot-ssa.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { forEachInstr, irValueTypes } from "../analysis/value-types.js";
import {
  flatMapArray,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { TYPED_ARRAY_COPY_END } from "../../runtime/contracts/realm-buffer-family.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { i32Const } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { booleanOf, F64, I32, numberConst, statementIf } from "./dynamic-value-types.js";

export function copyInBlocks(fn: IrFunction, program: LegalizationProgram): IrFunction {
  if (!holdsFamily(program, "typedArray")) return fn;
  /** The `length` of a typed array is the realm's, so that no one can tell how often it was read. */
  const readsLengths = (): boolean => program.memberIsRealms?.("length") === true && !program.objects.setsPrototypeOf;
  let holdsStore = false;
  forEachInstr(fn, ({ kind }) => (holdsStore ||= kind === "dyn.member_set"));
  if (!holdsStore) return fn;
  const facts: Facts = { defs: definitionsOf(fn), types: irValueTypes(fn) };
  let valueCount = fn.valueCount;
  const fresh = (): IrValueId => valueCount++ as IrValueId;
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const plan = isIrLoop(instr) ? copyLoopOf(instr, facts) : undefined;
      if (!plan || (typeof plan.end === "string" && !readsLengths())) return mapNestedBuffers(instr, rewrite);
      return withBlockCopy(instr as IrLoop, plan, facts, fresh);
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount, blocks };
}

type Facts = Parameters<typeof copyLoopOf>[1];

function withBlockCopy(loop: IrLoop, plan: CopyLoop, facts: Facts, fresh: () => IrValueId): readonly IrInstr[] {
  const { targetBase, sourceBase, end } = plan;
  const front = new FrontValues(plan, facts, fresh);
  const [target, source] = [front.variable(plan.target), front.variable(plan.source)];
  const start = front.counted();
  const copy = front.instrs;
  const bases = [targetBase, sourceBase].map((base) => (base === undefined ? front.constant(0) : front.number(base)));
  const [limit, endOf, copied] = [front.limit(end), fresh(), fresh()];
  copy.push(i32Const(TYPED_ARRAY_COPY_END[typeof end === "string" ? end : "count"], endOf));
  copy.push(realmCall("js.object.typed-array-copy", [target, source, ...bases, start, limit, endOf], copied));

  const behind = new FrontValues(plan, facts, fresh);
  const written = behind.writeCounter(behind.reached(end, { target, source }));
  const isDone = fresh();
  const [no, tests] = [fresh(), front.allTests()];
  return [
    ...front.reads,
    ...tests.instrs,
    {
      kind: "if",
      cond: tests.answer,
      then: copy,
      thenValue: copied,
      else: [i32Const(0, no)],
      elseValue: no,
      result: isDone,
      resultType: I32,
    },
    statementIf(isDone, [...behind.reads, ...behind.instrs, written], [loop]),
  ];
}

/** The steady values of a loop, read in front of it or behind it. */
class FrontValues {
  /** The variables, which come first, and what is calculated of them once they hold Numbers. */
  readonly reads: IrInstr[] = [];
  readonly instrs: IrInstr[] = [];
  private readonly dynamic: IrValueId[] = [];

  constructor(
    private readonly plan: CopyLoop,
    private readonly facts: Facts,
    private readonly fresh: () => IrValueId,
  ) {}

  private inner(value: IrValueId): IrInstr | undefined {
    const def = this.facts.defs.get(value);
    return def && this.plan.isInside(def) ? def : undefined;
  }

  variable(value: IrValueId): IrValueId {
    const def = this.inner(value);
    if (!def) return value;
    const result = this.fresh();
    this.reads.push({ ...def, result } as IrInstr);
    return result;
  }

  constant(value: number): IrValueId {
    return this.added((result) => numberConst(value, result));
  }

  private added(make: (result: IrValueId) => IrInstr): IrValueId {
    const result = this.fresh();
    this.instrs.push(make(result));
    return result;
  }

  /** The f64 of `value`. */
  number(value: IrValueId): IrValueId {
    const held = this.calculated(value);
    return this.isInteger(value) ? this.converted("f64.convert_i32_s", held, F64) : held;
  }

  private isInteger(value: IrValueId): boolean {
    const type = this.facts.types.get(value)!;
    return type.kind === "val" && type.val.kind === "i32";
  }

  private converted(op: "f64.convert_i32_s" | "i32.trunc_sat_f64_s", rand: IrValueId, resultType: IrType): IrValueId {
    return this.added((result) => ({ kind: "unary", op, rand, result, resultType }));
  }

  /** The i32 of an i32 `value`, and the f64 of any other. */
  private calculated(value: IrValueId): IrValueId {
    const def = this.inner(value);
    if (def?.kind === "const") return this.added((result) => ({ ...def, result }));
    const same = def && sameNumberIn(def, this.facts.types);
    if (same !== undefined) return this.number(same);
    const operation = def && numberOperationOf(def);
    if (operation) {
      const [lhs, rhs] = operation.operands.map((operand) => this.calculated(operand)) as [IrValueId, IrValueId];
      const resultType = this.isInteger(value) ? I32 : F64;
      return this.added((result) => ({ kind: "binary", op: operation.number, lhs, rhs, result, resultType }));
    }
    const held = this.variable(value);
    if (this.facts.types.get(value)!.kind !== "dynamic") return held;
    this.dynamic.push(held);
    return this.added((result) => ({
      kind: "unbox",
      value: held,
      tagId: JS_TAG_IDS.NumberF64,
      result,
      resultType: F64,
    }));
  }

  /** The counter, as an f64. */
  counted(): IrValueId {
    const type = this.facts.types.get(this.plan.step)!;
    const start = this.added((result) => readSlot(this.plan.counter, result, type));
    return this.isInteger(this.plan.step) ? this.converted("f64.convert_i32_s", start, F64) : start;
  }

  /** The write of the f64 `count` into the counter. */
  writeCounter(count: IrValueId): IrInstr {
    const { counter, step } = this.plan;
    return writeSlot(counter, this.isInteger(step) ? this.converted("i32.trunc_sat_f64_s", count, I32) : count);
  }

  /** The end that the copy is told, which is none where it takes a length. */
  limit(end: CopyLoop["end"]): IrValueId {
    return typeof end === "string" ? this.constant(0) : this.number(end);
  }

  /** What the counter ends at. */
  reached(end: CopyLoop["end"], arrays: { readonly target: IrValueId; readonly source: IrValueId }): IrValueId {
    if (typeof end !== "string") return this.number(end);
    const array = end === "source length" ? arrays.source : arrays.target;
    return this.added((result) => realmCall("js.object.typed-array-count", [array], result));
  }

  /** Whether every variable that {@link number} opens holds a Number. */
  allTests(): { readonly instrs: readonly IrInstr[]; readonly answer: IrValueId } {
    const yes = this.fresh();
    const instrs: IrInstr[] = [i32Const(1, yes)];
    const answer = [...new Set(this.dynamic)].reduce((all, value) => {
      const [isNumber, both] = [this.fresh(), this.fresh()];
      instrs.push({ kind: "tag.test", value, tagId: JS_TAG_IDS.NumberF64, result: isNumber, resultType: I32 });
      instrs.push(booleanOf("i32.and", all, isNumber, both));
      return both;
    }, yes);
    return { instrs, answer };
  }
}
