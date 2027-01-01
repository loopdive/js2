// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Who releases the references to CPython's objects. A call gives its caller a reference, which belongs to the statement
 * or to the arm of an expression that it stands in, until a variable, a container or the caller claims it. What a
 * variable holds is borrowed: nothing is counted to read it.
 */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { PythonBody, PythonValue } from "../body.js";
import { floatConstant, isNaNumber } from "../numbers.js";
import { I32, irTypeOf, isAddress, isCounted, OBJECT, type ValueType } from "../types.js";
import { i32 } from "./runtime.js";

const givesReference = (result: unknown): result is PythonValue =>
  typeof result === "object" && isCounted((result as Partial<PythonValue>).type);

interface Slot {
  readonly slot: number;
  readonly type: ValueType;
}

export class Ownership {
  private temporaries = new Set<IrValueId>();
  /** The variables that hold references, each of which is null from the start of the function on. */
  private readonly slots = new Map<string, Slot>();

  /** How many `finally` the code here stands in front of. */
  private finallies = 0;
  /** Whether the function is returning, for each `finally` that still has to run before. */
  private returning: number | undefined;

  constructor(private readonly body: PythonBody) {}

  /** The statement here has the reference `id`. */
  own(id: IrValueId, type: ValueType = OBJECT): PythonValue {
    this.temporaries.add(id);
    return { type, id };
  }

  /** The references that the statement here has of `values`, for `within`. */
  take(values: readonly PythonValue[]): readonly IrValueId[] {
    return values.flatMap(({ id }) => (this.temporaries.delete(id) ? [id] : []));
  }

  /** The object with a reference that whoever asks takes over. */
  claim({ id, range }: PythonValue): IrValueId {
    // An integer with a range is a number.
    if (!this.temporaries.delete(id) && !range) this.retain(id);
    return id;
  }

  /** The object of a variable that other code can change: with a reference, in case it does. */
  retained(id: IrValueId, type: ValueType = OBJECT): PythonValue {
    this.retain(id);
    return this.own(id, type);
  }

  /** `value`, whatever the statement here does to the variable that it can come from. */
  kept(value: PythonValue): PythonValue {
    const { type, id, range } = value;
    return !isCounted(type) || range || this.temporaries.has(id) ? value : this.retained(id, type);
  }

  /** Run `use`, which can claim `value` and change the variable that it comes from. The statement here has it afterwards. */
  lend(value: PythonValue, use: () => void): void {
    const { type, id, range } = this.kept(value);
    const hasReference = isCounted(type) && !range;
    if (hasReference) this.retain(id);
    use();
    if (!hasReference) return;
    if (this.temporaries.has(id)) this.release(id);
    else this.temporaries.add(id);
  }

  /** What `use` answers, which needs `values` but does not take over the references that the statement here has. */
  borrowed<T>(values: readonly PythonValue[], use: () => T): T {
    const owned = this.take(values);
    const result = use();
    for (const id of owned) this.temporaries.add(id);
    return result;
  }

  /**
   * What `lower` answers, without the objects it needed for that. An object that is the answer is claimed for whoever
   * asks. The references `given`, which `take` answered, are for `lower`.
   */
  within<T>(lower: () => T, given: readonly IrValueId[] = []): T {
    if (!this.body.runtime) return lower();
    const outer = this.temporaries;
    this.temporaries = new Set(given);
    const result = lower();
    if (givesReference(result)) this.claim(result);
    this.releaseTemporaries();
    this.temporaries = outer;
    return result;
  }

  /** Declare the variables of the function that hold objects. */
  begin(): void {
    for (const [name, type] of this.body.objectVariables) this.slotOf(name, type);
  }

  slotOf(name: string, type: ValueType): number {
    const { builder } = this.body;
    const known = this.slots.get(name);
    if (known) return known.slot;
    this.body.addObjectVariable(name, type);
    const slot = builder.declareSlot(name, { kind: type === OBJECT ? "i32" : "f64" });
    this.slots.set(name, { slot, type });
    builder.emitSlotWrite(slot, this.nothing(type));
    return slot;
  }

  private nothing(type: ValueType): IrValueId {
    return type === OBJECT ? i32(this.body, 0) : floatConstant(this.body, 0);
  }

  write(slot: number, value: PythonValue): void {
    const { builder } = this.body;
    const claimed = this.claim(value);
    const before = builder.emitSlotReadAs(slot, irTypeOf(value.type));
    builder.emitSlotWrite(slot, claimed);
    this.release(before);
  }

  clear(slot: number): void {
    const { builder } = this.body;
    this.release(builder.emitSlotReadAs(slot, I32));
    builder.emitSlotWrite(slot, i32(this.body, 0));
  }

  /** The function returns here. */
  releaseAll(): void {
    this.releaseTemporaries();
    if (this.finallies) this.note(this.returning!, 1);
    else this.releaseVariables();
  }

  /** Emit the code in front of a `finally`, which still needs the variables after a `return` there. */
  beforeFinally(lower: () => void): void {
    if (!this.body.runtime?.knowledge.isUsed) {
      lower();
      return;
    }
    this.returning ??= this.body.builder.declareSlot("$returning", { kind: "i32" });
    if (!this.finallies) this.note(this.returning, 0);
    this.finallies++;
    lower();
    this.finallies--;
  }

  /** Emit the code of a `finally`. What ends it early, such as a `break`, also ends the return. */
  inFinally(lower: () => void): void {
    const { body, returning } = this;
    if (returning === undefined) {
      lower();
      return;
    }
    const { builder } = body;
    const isReturning = builder.declareSlot("$isReturning", { kind: "i32" });
    builder.emitSlotWrite(isReturning, builder.emitSlotRead(returning));
    this.note(returning, 0);
    lower();
    if (!body.bound) return;
    if (this.finallies) builder.emitSlotWrite(returning, builder.emitSlotRead(isReturning));
    else {
      const then = builder.collectBodyInstrs(() => this.releaseVariables());
      builder.emitIfStmt({ cond: builder.emitSlotRead(isReturning), then, else: [] });
    }
  }

  /** Null has no reference to release. */
  release(id: IrValueId): void {
    this.count(id, "Py_DecRef", "js2_release_integer");
  }

  private retain(id: IrValueId): void {
    this.count(id, "Py_IncRef", "js2_retain_integer");
  }

  private count(id: IrValueId, ofObject: string, ofInteger: string): void {
    const { body } = this;
    const { builder } = body;
    if (isAddress(builder.typeOf(id))) body.runtime!.callWithoutResult(body, ofObject, id);
    else body.rarely(isNaNumber(body, id), () => body.runtime!.callWithoutResult(body, ofInteger, id));
  }

  private note(slot: number, value: number): void {
    this.body.builder.emitSlotWrite(slot, i32(this.body, value));
  }

  private releaseVariables(): void {
    for (const { slot, type } of this.slots.values())
      this.release(this.body.builder.emitSlotReadAs(slot, irTypeOf(type)));
  }

  private releaseTemporaries(): void {
    // Where control does not get to, nothing is left to release.
    if (this.body.bound) for (const id of this.temporaries) this.release(id);
    this.temporaries.clear();
  }
}
