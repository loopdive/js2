// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9450, ADR-0023 decision B) A loop that only copies elements, behind one try to copy them all at once:
 *
 *     if (n and offset hold Numbers && copied(to, from, offset, 0, i, n)) i = n; else { the loop as it was }
 *
 * The realm copies where both are typed arrays of one element type that hold every element the loop would touch, and the
 * loop would not read what it wrote. In every other case it changes nothing.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { copyLoopOf, sameNumberIn, numberOperationOf, type CopyLoop } from "../analysis/copy-loops.js";
import { isIrLoop, type IrLoop } from "../analysis/slot-ssa.js";
import type { Definitions } from "../analysis/steady-array-reads.js";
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
import { irDynamic, type IrType } from "../core/types.js";
import { TYPED_ARRAY_COPY_END } from "../../runtime/contracts/realm-buffer-family.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { i32Const } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { F64, I32, numberConst, statementIf, sum } from "./dynamic-value-types.js";
import { boxedNumber, EntryTests, unboxedNumber } from "./entry-tests.js";

export function copyInBlocks(fn: IrFunction, allocations: AllocSiteRegistry, program: LegalizationProgram): IrFunction {
  if (!holdsFamily(program, "typedArray") || !holdsStoringLoop(fn)) return fn;
  const facts: Definitions = { defs: definitionsOf(fn), types: irValueTypes(fn) };
  let valueCount = fn.valueCount;
  const front = (plan: CopyLoop) => new LoopValues(plan, facts, allocations, () => valueCount++ as IrValueId);
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const plan = isIrLoop(instr) ? copyLoopOf(instr, facts) : undefined;
      if (!plan || (typeof plan.end === "string" && !lengthsAreRealms(program)))
        return mapNestedBuffers(instr, rewrite);
      return withBlockCopy(instr as IrLoop, plan, front(plan), front(plan));
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount, blocks };
}

/** Whether a loop of `fn` may store into an element. */
function holdsStoringLoop(fn: IrFunction): boolean {
  let [loops, stores] = [false, false];
  forEachInstr(fn, (instr) => {
    loops ||= isIrLoop(instr);
    stores ||= instr.kind === "dyn.member_set";
  });
  return loops && stores;
}

/** Whether every typed array has the realm's `length`, so that no one can tell how often it was read. */
const lengthsAreRealms = (program: LegalizationProgram): boolean =>
  program.memberIsRealms?.("length") === true &&
  !program.objects.setsPrototypeOf &&
  !program.objects.deletes &&
  !holdsFamily(program, "reflect");

/** `loop` behind a try to copy at once. `front` and `behind` are its values in front of the copy and behind it. */
function withBlockCopy(loop: IrLoop, plan: CopyLoop, front: LoopValues, behind: LoopValues): readonly IrInstr[] {
  const { end } = plan;
  const arrays = { target: front.variable(plan.target), source: front.variable(plan.source) };
  const places = [plan.targetBase, plan.sourceBase].map((base) =>
    base === undefined ? front.constant(0) : front.number(base),
  );
  const start = front.counted();
  const limit = typeof end === "string" ? front.constant(0) : front.number(end);
  const endOf = front.added((result) =>
    i32Const(TYPED_ARRAY_COPY_END[typeof end === "string" ? end : "count"], result),
  );
  const operands = [arrays.target, arrays.source, ...places, start, limit, endOf];
  const copied = front.added((result) => realmCall("js.object.typed-array-copy", operands, result));
  const { instrs, answer } = front.ifNumbers(copied);
  const written = behind.writeCounter(end, arrays);
  return [...instrs, statementIf(answer, [...behind.reads, ...behind.instrs, ...written], [loop])];
}

/** The steady values and the counter of a loop, read outside of it. */
class LoopValues {
  /** The variables, which come first, and what is calculated of them once they hold Numbers. */
  readonly reads: IrInstr[] = [];
  readonly instrs: IrInstr[] = [];
  private readonly tests: EntryTests;

  constructor(
    private readonly plan: CopyLoop,
    private readonly facts: Definitions,
    private readonly allocations: AllocSiteRegistry,
    private readonly fresh: () => IrValueId,
  ) {
    this.tests = new EntryTests(fresh);
  }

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

  added(make: (result: IrValueId) => IrInstr): IrValueId {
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
    const same = def && sameNumberIn(def, this.facts);
    if (same !== undefined) return this.number(same);
    const operation = def && numberOperationOf(def);
    if (operation) {
      const [lhs, rhs] = operation.operands.map((operand) => this.calculated(operand)) as [IrValueId, IrValueId];
      const resultType = this.isInteger(value) ? I32 : F64;
      return this.added((result) => ({ kind: "binary", op: operation.number, lhs, rhs, result, resultType }));
    }
    const held = this.variable(value);
    return this.isDynamic(value) ? this.opened(held) : held;
  }

  private isDynamic(value: IrValueId): boolean {
    return this.facts.types.get(value)!.kind === "dynamic";
  }

  /** The Number in the box `held`, once the tests hold. */
  private opened(held: IrValueId): IrValueId {
    this.tests.number(held);
    return this.added((result) => unboxedNumber(held, result));
  }

  /** The counter, as an f64. */
  counted(): IrValueId {
    const { counter, step } = this.plan;
    const start = this.fresh();
    this.reads.push(readSlot(counter, start, this.isDynamic(step) ? irDynamic() : this.facts.types.get(step)!));
    if (this.isDynamic(step)) return this.opened(start);
    return this.isInteger(step) ? this.converted("f64.convert_i32_s", start, F64) : start;
  }

  /** Writes what the counter ends at. */
  writeCounter(
    end: CopyLoop["end"],
    arrays: { readonly target: IrValueId; readonly source: IrValueId },
  ): readonly IrInstr[] {
    const { counter, step } = this.plan;
    let last: IrValueId;
    if (typeof end === "string") {
      const array = end === "source length" ? arrays.source : arrays.target;
      last = this.added((result) => realmCall("js.object.typed-array-count", [array], result));
    } else {
      // The counter was added up, so it is 0 where the end is -0.
      const [limit, zero] = [this.number(end), this.constant(0)];
      last = this.added((result) => sum(limit, zero, result));
    }
    if (this.isInteger(step)) last = this.converted("i32.trunc_sat_f64_s", last, I32);
    else if (this.isDynamic(step)) last = this.added((result) => boxedNumber(last, result, this.allocations));
    return [writeSlot(counter, last)];
  }

  /** Everything read here, and the i32 `answer` calculated here, which is 0 where a variable holds no Number. */
  ifNumbers(answer: IrValueId): { readonly instrs: readonly IrInstr[]; readonly answer: IrValueId } {
    if (this.tests.isEmpty) return { instrs: [...this.reads, ...this.instrs], answer };
    const [cond, no, result] = [this.tests.all(), this.fresh(), this.fresh()];
    const chosen: IrInstr = {
      kind: "if",
      cond,
      then: this.instrs,
      thenValue: answer,
      else: [i32Const(0, no)],
      elseValue: no,
      result,
      resultType: I32,
    };
    return { instrs: [...this.reads, ...this.tests.instrs, chosen], answer: result };
  }
}
