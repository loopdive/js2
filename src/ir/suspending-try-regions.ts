// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8137) The protected regions of a suspending body's state graph (`suspending-state-graph.ts`). A `try` protects its
 * states with handlers: a throw inside it enters the `catch` or `finally` entry, and a generator's `return(v)` at a
 * resume inside it enters the `finally`'s return entry. A handler entry sees the slots of every point inside the
 * region, so the slots the region writes are pinned to a phi at its head, and each write of one inside the region ends
 * its state in a `goto` that updates the phi. A `finally` is a join whose carried values are the completion record (a
 * code and a value): every way into it (normal end, `return`, `break`/`continue` past it, a throw, a `return(v)`)
 * arrives with its own code, and after the `finally` body the code selects the continuation.
 *
 * (#8139) A `yield*`'s yield of its inner iterator's result object (`gen.delegate`) is protected by a handler of its
 * own, whose entry and return entry deliver `throw(e)` and `return(v)` to the inner iterator instead of the generator.
 */

import { enclosingHandler, type IrAsyncResumeValue } from "./core/async-plan.js";
import {
  irVal,
  type IrInstr,
  type IrInstrGenDelegate,
  type IrInstrTry,
  type IrLabelId,
  type IrType,
  type IrValueId,
} from "./nodes.js";
import type { GraphHandler, GraphState, SuspendCause } from "./suspending-state-graph.js";
import { RESUME_MODE } from "../shared/contracts/frame-auxiliaries.js";
import {
  I32,
  Join,
  refuse,
  StateGraphCore,
  writtenSlots,
  type SlotValues,
  type Target,
} from "./suspending-state-joins.js";

/** The type of a thrown value, a `return(v)`'s value and a completion record's value. */
const EXTERNREF = irVal({ kind: "externref" });

export interface LabelTargets {
  readonly break: Target;
  readonly continue?: Target;
}

/** A bound label: its targets, and the number of `finally` blocks around its statement. */
interface BoundLabel extends LabelTargets {
  readonly finallies: number;
}

/** How a `try` block or its `catch` is left: the continuation a `finally` resumes after its body. */
type Exit = { readonly kind: "normal" } | { readonly kind: "throw" } | Departure;
/** A `return`, or a `break`/`continue` to a label. */
type Departure =
  | { readonly kind: "return" }
  | { readonly kind: "jump"; readonly label: IrLabelId; readonly mode: "break" | "continue" };

/**
 * A `finally` block: its handler, and a join whose carried values are the completion record, its exit's code and
 * value.
 */
class Finally {
  readonly exits: Exit[] = [];
  readonly join: Join;
  constructor(
    readonly handler: GraphHandler,
    code: IrValueId,
    value: IrValueId,
  ) {
    this.join = new Join([code, value]);
  }

  code(exit: Exit): number {
    const found = this.exits.findIndex(
      (other) =>
        other.kind === exit.kind &&
        (other.kind !== "jump" || (exit.kind === "jump" && other.label === exit.label && other.mode === exit.mode)),
    );
    return found >= 0 ? found : this.exits.push(exit) - 1;
  }
}

export abstract class TryRegionGraph extends StateGraphCore {
  readonly handlers: GraphHandler[] = [];
  private readonly labels = new Map<IrLabelId, BoundLabel>();
  /** The `finally` blocks around the current point, innermost last. */
  private readonly finallies: Finally[] = [];

  protected abstract walk(instrs: readonly IrInstr[]): void;
  protected abstract suspendTo(state: GraphState, cause: SuspendCause, result: IrValueId, resultType: IrType): void;

  protected bindLabel(label: IrLabelId, targets: LabelTargets): void {
    this.labels.set(label, { ...targets, finallies: this.finallies.length });
  }

  protected unbindLabel(label: IrLabelId): void {
    this.labels.delete(label);
  }

  /**
   * A `try`: its block, then its `catch` (entered with the thrown value in its binding's slot), protected by a handler
   * each; a `finally` joins every way out of both, then continues as its completion record selects.
   */
  protected tryStatement(instr: IrInstrTry): void {
    const exit = new Join();
    const outer = this.handler;
    const final =
      instr.finallyBody && new Finally(this.newHandler(outer, true), this.fresh(I32), this.fresh(EXTERNREF));
    const blockHandler = final?.handler.id ?? outer;
    const catchHandler = instr.catchClause && this.newHandler(blockHandler, false);
    const pins = this.pins;
    if (final) this.finallies.push(final);
    this.handler = catchHandler?.id ?? blockHandler;
    const head = this.loopHead(writtenSlots(instr.body, instr.catchClause?.body ?? []));
    this.pins = new Map([...pins, ...head.phis]);
    const headSlots = new Map(this.slots);
    const blockEnd = (): void => (final ? this.arriveFinally(final, { kind: "normal" }) : this.arrive(exit));
    this.walk(instr.body);
    blockEnd();
    this.handler = blockHandler;
    if (catchHandler) {
      const thrown = this.enterHandler(catchHandler.entry, headSlots);
      const { payloadSlot, body } = instr.catchClause!;
      if (payloadSlot >= 0) this.writeSlot(payloadSlot, thrown);
      this.walk(body);
      blockEnd();
    }
    this.handler = outer;
    this.pins = pins;
    if (final) {
      this.finallies.pop();
      const { entry, returnEntry } = final.handler;
      this.arriveFinally(final, { kind: "throw" }, this.enterHandler(entry, headSlots));
      if (returnEntry) this.arriveFinally(final, { kind: "return" }, this.enterHandler(returnEntry, headSlots));
      this.enter(final.join);
      this.walk(instr.finallyBody!);
      this.completeFinally(final, exit);
    }
    this.enter(exit);
  }

  /**
   * (#8139) A `yield*`'s yield of its inner result object, whose resumption a handler of its own protects: `next(v)`,
   * `throw(e)` (the handler's entry) and `return(v)` (its return entry) each write the value they send and their resume
   * mode to the instruction's slots, then continue after it.
   */
  protected delegate(instr: IrInstrGenDelegate): void {
    const outer = this.handler;
    const handler = this.newHandler(outer, true);
    const slots = this.slots;
    this.handler = handler.id;
    const yielded = this.resolve(instr.operand);
    this.suspendTo(this.current!, { cause: "yield", yielded, delegated: true }, this.fresh(EXTERNREF), EXTERNREF);
    this.handler = outer;
    const exit = new Join();
    const entries = [
      [this.current!, RESUME_MODE.next],
      [handler.entry, RESUME_MODE.throw],
      [handler.returnEntry!, RESUME_MODE.return],
    ] as const;
    for (const [entry, mode] of entries) {
      this.writeSlot(instr.receivedSlot, this.enterHandler(entry, slots));
      this.writeSlot(instr.modeSlot, this.constant({ kind: "i32", value: mode }, I32));
      this.arrive(exit);
    }
    this.enter(exit);
  }

  /** A handler of the region inside `parent`'s, whose entries bind the thrown value or (`returns`) `return(v)`'s. */
  private newHandler(parent: number | null, returns: boolean): GraphHandler {
    const handler: GraphHandler = {
      id: this.handlers.length,
      entry: this.handlerEntry("rejected", parent),
      returns,
      parent,
    };
    this.handlers.push(handler);
    return handler;
  }

  /** A handler's entry, protected by `parent`, the handler around its region. */
  private handlerEntry(source: IrAsyncResumeValue["source"], parent: number | null): GraphState {
    return this.newState({ value: this.fresh(EXTERNREF), type: EXTERNREF, source }, parent);
  }

  /** Make the return entry a `return(v)` at a resume of the current point enters, if a `finally` is around it. */
  protected needReturnEntry(): void {
    const final = enclosingHandler(
      (id) => this.handlers[id],
      this.handler,
      (handler) => handler.returns,
    );
    if (final) final.returnEntry ??= this.handlerEntry("returned", final.parent);
  }

  /** Continue in a handler's (or a resumed) entry, with the slots of the region's head; returns the value it binds. */
  private enterHandler(entry: GraphState, slots: SlotValues): IrValueId {
    this.slots = new Map(slots);
    this.moveTo(entry);
    return entry.resume!.value;
  }

  /** Arrive at `final` with the completion record of `exit`: its code, and `value` (or null where it has none). */
  private arriveFinally(final: Finally, exit: Exit, value?: IrValueId): void {
    if (!this.current) return;
    const code = this.constant({ kind: "i32", value: final.code(exit) }, I32);
    this.arrive(final.join, [code, value ?? this.constant({ kind: "null", ty: EXTERNREF }, EXTERNREF)]);
  }

  /** A `return` or a `break`/`continue`: through the innermost `finally` it leaves, if any. */
  protected leave(exit: Departure, value?: IrValueId): void {
    if (!this.current) return;
    const final = this.finallies.at(-1);
    if (exit.kind === "return") {
      if (!final) this.end(this.resolution(value));
      else this.arriveFinally(final, exit, value ?? refuse());
      return;
    }
    const bound = this.labels.get(exit.label) ?? refuse();
    if (final && bound.finallies < this.finallies.length) this.arriveFinally(final, exit);
    else this.arrive(bound[exit.mode] ?? refuse());
  }

  /** After a `finally` body: each exit that arrived at it continues, selected by the completion record's code. */
  private completeFinally(final: Finally, exit: Join): void {
    const [code, value] = final.join.carried.map(this.resolve) as [IrValueId, IrValueId];
    const resume = (taken: Exit): void => {
      if (taken.kind === "normal") this.arrive(exit);
      else if (taken.kind === "throw") this.end({ kind: "reject", reason: value });
      else this.leave(taken, value);
    };
    for (const [index, taken] of final.exits.entries()) {
      if (!this.current) return;
      if (index === final.exits.length - 1) {
        resume(taken);
        return;
      }
      const [match, next] = this.branch(this.equals(code, "i32", index));
      this.moveTo(match);
      resume(taken);
      this.moveTo(next);
    }
  }
}
