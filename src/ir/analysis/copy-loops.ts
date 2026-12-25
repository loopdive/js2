// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9450) The loops that only copy elements from one object to another, one after the other:
 *
 *     while (i < n) { to[offset + i] = from[start + i]; i = i + 1; }
 *
 * Everything but the counter keeps its value: the loop stores into an element, which a guard finds to be a typed
 * array's, and calls nothing. So what the loop reads can be read in front of it. `program/block-copy-loops.ts` builds the
 * guard and the copy.
 */
import { directUses, type IrBinop, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { dynamicOperationOf } from "./number-loops.js";
import type { IrLoop } from "./slot-ssa.js";
import { isLengthKey, variableRead } from "./steady-array-reads.js";

export interface CopyLoop {
  /** The slot that counts the elements, as an f64 or an i32. */
  readonly counter: number;
  /** What a pass writes into it. */
  readonly step: IrValueId;
  readonly target: IrValueId;
  readonly source: IrValueId;
  /** What is added to the counter for the place of an element; `undefined` for nothing. */
  readonly targetBase: IrValueId | undefined;
  readonly sourceBase: IrValueId | undefined;
  /** The loop ends in front of this count, or where the object it names has no more elements. */
  readonly end: IrValueId | "target length" | "source length";
  /** Whether the loop itself defines the value of `instr`. */
  readonly isInside: (instr: IrInstr) => boolean;
}

interface Definitions {
  readonly defs: ReadonlyMap<IrValueId, IrInstr>;
  readonly types: ReadonlyMap<IrValueId, IrType>;
}

type Member = Extract<IrInstr, { kind: "dyn.member_get" }>;

/** What `loop` copies, if it does nothing else. */
export function copyLoopOf(loop: IrLoop, facts: Definitions): CopyLoop | undefined {
  if (loop.params?.length || (loop.kind === "while.loop" && loop.postCond)) return undefined;
  const passed = loop.kind === "for.loop" ? [...loop.body, ...loop.update] : loop.body;
  const store = passed.find((instr) => instr.kind === "dyn.member_set");
  const read = store && facts.defs.get(store.value);
  const step = passed.at(-1);
  if (!store || read?.kind !== "dyn.member_get" || step?.kind !== "slot.write") return undefined;
  const instrs = [...loop.cond, ...passed];
  const [target, source] = [store.recv, read.recv];
  const steady = new SteadyValues(instrs, step.slotIndex, facts);
  if (!steady.isVariable(target) || !steady.isVariable(source) || !steady.countsUp(step.value)) return undefined;
  const [targetBase, sourceBase] = [steady.baseOf(store.key), steady.baseOf(read.key)];
  const end = steady.endOf(loop.condValue, { target, source });
  if (!targetBase || !sourceBase || !end) return undefined;
  const roots: readonly (IrInstr | undefined)[] = [store, read, step, end.length];
  if (!instrs.every((instr) => roots.includes(instr) || steady.isUnderstood(instr))) return undefined;
  return {
    counter: step.slotIndex,
    step: step.value,
    target,
    source,
    targetBase: targetBase.value,
    sourceBase: sourceBase.value,
    end: end.value,
    isInside: (instr) => instrs.includes(instr),
  };
}

/** The values of one loop without a loop or a branch in it. */
class SteadyValues {
  private readonly inside: ReadonlySet<IrInstr>;
  /** What was followed on the way to a place, an object or the end. */
  private readonly understood = new Set<IrInstr>();

  constructor(
    instrs: readonly IrInstr[],
    private readonly counter: number,
    private readonly facts: Definitions,
  ) {
    this.inside = new Set(instrs);
  }

  isUnderstood(instr: IrInstr): boolean {
    return this.understood.has(instr);
  }

  /** The instruction in the loop that defines `value`. */
  private inner(value: IrValueId): IrInstr | undefined {
    const def = this.facts.defs.get(value);
    if (!def || !this.inside.has(def)) return undefined;
    this.understood.add(def);
    return def;
  }

  private variableIn(value: IrValueId) {
    const def = this.inner(value);
    return def && variableRead(def, (slot) => slot === this.counter);
  }

  /** Whether `value` comes from in front of the loop, or from a variable that the loop does not write. */
  isVariable(value: IrValueId): boolean {
    return this.inner(value) === undefined || this.variableIn(value) !== undefined;
  }

  /** Whether `value` is a Number that is the same in every pass, if the variables it is made of hold Numbers. */
  holds(value: IrValueId): boolean {
    const type = this.facts.types.get(value);
    if (!isNumberType(type) && type?.kind !== "dynamic") return false;
    if (this.isVariable(value)) return true;
    const def = this.inner(value)!;
    if (def.kind === "const") return true;
    const same = sameNumberIn(def, this.facts.types);
    const operands = same === undefined ? numberOperationOf(def)?.operands : [same];
    return operands?.every((operand) => this.holds(operand)) === true;
  }

  /** The instruction that calculates the Number `value`, behind the steps that only give it another form. */
  private numberIn(value: IrValueId): IrInstr | undefined {
    const def = this.inner(value);
    const same = def && sameNumberIn(def, this.facts.types);
    return same === undefined ? def : this.numberIn(same);
  }

  private isCounter(value: IrValueId): boolean {
    const def = this.numberIn(value);
    return def?.kind === "slot.read" && def.slotIndex === this.counter && isNumberType(def.resultType ?? undefined);
  }

  countsUp(next: IrValueId): boolean {
    const sum = this.sumOf(next);
    const one = sum && this.numberIn(sum.steady);
    return one?.kind === "const" && (one.value.kind === "f64" || one.value.kind === "i32") && one.value.value === 1;
  }

  /**
   * The counter and a value that is the same in every pass, added up last. An i32 sum that wraps is no place in an array
   * either way.
   */
  private sumOf(value: IrValueId): { readonly steady: IrValueId } | undefined {
    const def = this.numberIn(value);
    const sum = def && numberOperationOf(def);
    if (sum?.number !== "f64.add" && sum?.number !== "i32.add") return undefined;
    const [lhs, rhs] = sum.operands;
    if (this.isCounter(rhs) && this.holds(lhs)) return { steady: lhs };
    return this.isCounter(lhs) && this.holds(rhs) ? { steady: rhs } : undefined;
  }

  /** What `key` adds to the counter. */
  baseOf(key: IrValueId): { readonly value: IrValueId | undefined } | undefined {
    if (this.isCounter(key)) return { value: undefined };
    const sum = this.sumOf(key);
    return sum && { value: sum.steady };
  }

  /** The end that the condition compares the counter with, and the instruction that reads it if it is a length. */
  endOf(
    condition: IrValueId,
    { target, source }: { readonly target: IrValueId; readonly source: IrValueId },
  ): { readonly value: CopyLoop["end"]; readonly length?: Member } | undefined {
    const test = this.inner(condition);
    const comparison = test && numberOperationOf(test);
    const isBelow = comparison?.number === "f64.lt" || comparison?.number === "i32.lt_s";
    if (!isBelow && comparison?.number !== "f64.gt" && comparison?.number !== "i32.gt_s") return undefined;
    const [lhs, rhs] = comparison.operands;
    const [count, end] = isBelow ? [lhs, rhs] : [rhs, lhs];
    if (!this.isCounter(count)) return undefined;
    const length = this.lengthIn(end);
    if (!length) return this.holds(end) ? { value: end } : undefined;
    if (this.isSame(length.recv, source)) return { value: "source length", length };
    return this.isSame(length.recv, target) ? { value: "target length", length } : undefined;
  }

  private lengthIn(end: IrValueId): Member | undefined {
    const def = this.numberIn(end);
    if (def?.kind !== "dyn.member_get" || !this.isVariable(def.recv) || !isLengthKey(def.key, this.facts.defs))
      return undefined;
    // The key is a box of the name.
    const key = this.inner(def.key);
    if (key) directUses(key).forEach((name) => this.inner(name));
    return def;
  }

  private isSame(one: IrValueId, other: IrValueId): boolean {
    const name = this.variableIn(one)?.name;
    return one === other || (name !== undefined && name === this.variableIn(other)?.name);
  }
}

const isNumberType = (type: IrType | undefined, kind?: "f64" | "i32"): boolean =>
  type?.kind === "val" && (kind ? type.val.kind === kind : type.val.kind === "f64" || type.val.kind === "i32");

/** The value that `instr` only puts into a box, takes out of one or converts, if a Number stays the same Number. */
export function sameNumberIn(instr: IrInstr, types: Definitions["types"]): IrValueId | undefined {
  switch (instr.kind) {
    case "dyn.to_number":
      return instr.value;
    case "unbox":
      return isNumberType(instr.resultType ?? undefined, "f64") ? instr.value : undefined;
    case "box":
      return instr.toType.kind === "dynamic" && isNumberType(types.get(instr.value), "f64") ? instr.value : undefined;
    case "unary":
      return instr.op === "f64.convert_i32_s" ? instr.rand : undefined;
    default:
      return undefined;
  }
}

const NUMBER_BINARIES: ReadonlySet<IrBinop> = new Set<IrBinop>([
  ...(["f64.add", "f64.sub", "f64.mul", "f64.lt", "f64.gt"] as const),
  ...(["i32.add", "i32.sub", "i32.mul", "i32.lt_s", "i32.gt_s"] as const),
]);

/** The operation of `instr` on two Numbers, whether it takes them in boxes or not. */
export function numberOperationOf(instr: IrInstr) {
  const operation =
    instr.kind === "binary"
      ? { number: instr.op, operands: [instr.lhs, instr.rhs] as const }
      : dynamicOperationOf(instr);
  return operation && NUMBER_BINARIES.has(operation.number) ? operation : undefined;
}
