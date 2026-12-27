// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Who releases the references to CPython's objects. A call gives its caller a reference, which belongs to the statement
 * or to the arm of an expression that it stands in, until a variable, a container or the caller claims it. What a
 * variable holds is borrowed: nothing is counted to read it.
 */
import type { IrValueId } from "../../../ir/core/nodes.js";
import type { PythonBody, PythonValue } from "../body.js";
import { I32, OBJECT } from "../types.js";
import { i32 } from "./runtime.js";

const givesObject = (result: unknown): result is PythonValue =>
  typeof result === "object" && (result as Partial<PythonValue>).type === OBJECT;

export class Ownership {
  private temporaries = new Set<IrValueId>();
  /** The variables that hold references, each of which is null from the start of the function on. */
  private readonly slots = new Map<string, number>();

  /** How many `finally` the code here stands in front of. */
  private finallies = 0;
  /** Whether the function is returning, for each `finally` that still has to run before. */
  private returning: number | undefined;

  constructor(private readonly body: PythonBody) {}

  /** The statement here has the reference `id`. */
  own(id: IrValueId): PythonValue {
    this.temporaries.add(id);
    return { type: OBJECT, id };
  }

  /** The object with a reference that whoever asks takes over. */
  claim({ id }: PythonValue): IrValueId {
    if (!this.temporaries.delete(id)) this.retain(id);
    return id;
  }

  /** The object of a variable that other code can change: with a reference, in case it does. */
  retained(id: IrValueId): PythonValue {
    this.retain(id);
    return this.own(id);
  }

  /** `value`, whatever the statement here does to the variable that it can come from. */
  kept(value: PythonValue): PythonValue {
    return value.type !== OBJECT || this.temporaries.has(value.id) ? value : this.retained(value.id);
  }

  /** Run `use`, which can claim `value` and change the variable that it comes from. The statement here has it afterwards. */
  lend(value: PythonValue, use: () => void): void {
    const { type, id } = this.kept(value);
    const isCounted = type === OBJECT;
    if (isCounted) this.retain(id);
    use();
    if (!isCounted) return;
    if (this.temporaries.has(id)) this.release(id);
    else this.temporaries.add(id);
  }

  /**
   * What `lower` answers, without the objects it needed for that. An object that is the answer is claimed for whoever
   * asks. The reference of `given` is for `lower`.
   */
  within<T>(lower: () => T, given?: PythonValue): T {
    if (!this.body.objects) return lower();
    const outer = this.temporaries;
    this.temporaries = new Set();
    if (given && outer.delete(given.id)) this.temporaries.add(given.id);
    const result = lower();
    if (givesObject(result)) this.claim(result);
    this.releaseTemporaries();
    this.temporaries = outer;
    return result;
  }

  /** Declare the variables of the function that hold objects. */
  begin(): void {
    for (const name of this.body.objectVariables) this.slotOf(name);
  }

  slotOf(name: string): number {
    const { builder } = this.body;
    let slot = this.slots.get(name);
    if (slot === undefined) {
      this.body.addObjectVariable(name);
      slot = builder.declareSlot(name, { kind: "i32" });
      this.slots.set(name, slot);
      builder.emitSlotWrite(slot, i32(this.body, 0));
    }
    return slot;
  }

  write(slot: number, value: PythonValue): void {
    const { builder } = this.body;
    const claimed = this.claim(value);
    const before = builder.emitSlotReadAs(slot, I32);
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
    if (!this.body.objects?.knowledge.isUsed) {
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
    this.body.objects!.callWithoutResult(this.body, "Py_DecRef", id);
  }

  private retain(id: IrValueId): void {
    this.body.objects!.callWithoutResult(this.body, "Py_IncRef", id);
  }

  private note(slot: number, value: number): void {
    this.body.builder.emitSlotWrite(slot, i32(this.body, value));
  }

  private releaseVariables(): void {
    for (const slot of this.slots.values()) this.release(this.body.builder.emitSlotReadAs(slot, I32));
  }

  private releaseTemporaries(): void {
    // Where control does not get to, nothing is left to release.
    if (this.body.bound) for (const id of this.temporaries) this.release(id);
    this.temporaries.clear();
  }
}
