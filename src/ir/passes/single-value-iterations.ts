// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10084) An iteration over an array literal of one element, `[x]`, or over a conditional with one as an arm
 * (`Array.isArray(x) ? x : [x]`), where nothing but the iteration sees the array. While arrays are iterated by the
 * realm's own functions, its steps are that value and the end, so the array need not be made: the front end's
 * `IR_DYN_ITERATOR_OPEN(iterable)` becomes `IR_DYN_ITERATOR_OPEN_SINGLE(value, single)` (`dynamic-iterator-record.ts`).
 */
import {
  IR_DYN_ITERATOR_DELEGATE,
  IR_DYN_ITERATOR_OPEN,
  IR_DYN_ITERATOR_OPEN_SINGLE,
} from "../../shared/contracts/dynamic-for-of-helper.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { forEachInstr } from "../analysis/value-types.js";
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import type { IrFunction, IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import { rewriteBlocks } from "./rewriting.js";
import { walksArraysAtOnce } from "../program/dynamic-iterator-record.js";
import { ARRAY_LITERAL_HELPER, isRuntimeCall } from "../program/dynamic-realm-calls.js";
import type { LegalizationProgram } from "../program/dynamic-value-kinds.js";
import { BOOLEAN, booleanConst } from "../program/dynamic-value-types.js";

export function iterateSingleValues(fn: IrFunction, program: LegalizationProgram): IrFunction {
  return walksArraysAtOnce(program) ? new SingleValues(fn).apply() : fn;
}

class SingleValues {
  private readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
  private readonly useCounts: Uint32Array;
  /** The element of each literal that is not made. */
  private readonly elements = new Map<IrValueId, IrValueId>();
  /** What the changed iterations iterate: a literal, or a conditional that chooses one, and its arms that do. */
  private readonly iterables = new Map<IrValueId, "always" | "then" | "else">();
  private valueCount: number;

  constructor(private readonly fn: IrFunction) {
    this.definitions = definitionsOf(fn);
    this.useCounts = useCountsOf(fn);
    this.valueCount = fn.valueCount;
  }

  apply(): IrFunction {
    // A `yield*` passes the result objects of an iterator on.
    const delegated = new Set<IrValueId>();
    const opens: IrInstrCall[] = [];
    forEachInstr(this.fn, (instr) => {
      if (isRuntimeCall(instr, IR_DYN_ITERATOR_DELEGATE)) delegated.add(instr.args[0]!);
      if (isRuntimeCall(instr, IR_DYN_ITERATOR_OPEN)) opens.push(instr);
    });
    for (const { args, result } of opens) if (!delegated.has(result!)) this.plan(args[0]!);
    if (this.iterables.size === 0) return this.fn;
    const blocks = rewriteBlocks(this.fn, (instr, out) => {
      if (instr.result !== null && this.elements.has(instr.result)) return;
      if (instr.kind === "if" && this.iterables.has(instr.result!))
        out.push({ ...instr, thenValue: this.valueOf(instr.thenValue), elseValue: this.valueOf(instr.elseValue) });
      else if (isRuntimeCall(instr, IR_DYN_ITERATOR_OPEN) && this.iterables.has(instr.args[0]!))
        out.push(...this.openSingle(instr));
      else out.push(instr);
    });
    return { ...this.fn, blocks, valueCount: this.valueCount };
  }

  /** The definition of `value`, where it is used once. */
  private usedOnce(value: IrValueId): IrInstr | undefined {
    return this.useCounts[value] === 1 ? this.definitions.get(value) : undefined;
  }

  private plan(iterable: IrValueId): void {
    if (this.takeElement(iterable)) this.iterables.set(iterable, "always");
    const choice = this.usedOnce(iterable);
    if (choice?.kind !== "if") return;
    const [then, otherwise] = [this.takeElement(choice.thenValue), this.takeElement(choice.elseValue)];
    if (then || otherwise) this.iterables.set(iterable, then && otherwise ? "always" : then ? "then" : "else");
  }

  private takeElement(literal: IrValueId): boolean {
    const element = this.elementOf(literal);
    if (element !== undefined) this.elements.set(literal, element);
    return element !== undefined;
  }

  /** The element of the array literal `value`, where that has one and is used once. */
  private elementOf(value: IrValueId): IrValueId | undefined {
    const made = this.usedOnce(value);
    if (!isRuntimeCall(made, ARRAY_LITERAL_HELPER)) return;
    // The arguments are the length, then an index and a value for each element that is no hole.
    const [length, , element, ...others] = made.args;
    const count = this.definitions.get(length!);
    const isOne = count?.kind === "const" && count.value.kind === "f64" && count.value.value === 1;
    return isOne && others.length === 0 ? element : undefined;
  }

  /** The element in place of a literal that is not made. */
  private valueOf(value: IrValueId): IrValueId {
    return this.elements.get(value) ?? value;
  }

  private openSingle(open: IrInstrCall): IrInstr[] {
    const iterable = open.args[0]!;
    const opened = (single: IrValueId): IrInstr => ({
      ...open,
      target: irRuntimeFuncRef(IR_DYN_ITERATOR_OPEN_SINGLE),
      args: [this.valueOf(iterable), single],
    });
    const arms = this.iterables.get(iterable);
    const choice = this.definitions.get(iterable);
    if (arms === "then" && choice?.kind === "if") return [opened(choice.cond)];
    const single = this.valueCount++ as IrValueId;
    if (arms === "else" && choice?.kind === "if")
      return [{ kind: "unary", op: "i32.eqz", rand: choice.cond, result: single, resultType: BOOLEAN }, opened(single)];
    return [booleanConst(true, single), opened(single)];
  }
}
