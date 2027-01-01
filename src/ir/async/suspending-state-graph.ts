// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8128) The state graph of a suspending body: its blocks and the structured control instructions it takes apart
 * (`if`, loops, labelled blocks, `switch`, `break`/`continue`, `return`, (#8137) `try` and `throw`) become plan states
 * joined by `goto` and `branch`, and each suspension ends a state whose successor binds the resumed value. The states,
 * slots and joins are `suspending-state-joins.ts`'s, the protected regions of a `try` `suspending-try-regions.ts`'s.
 *
 * The producer (`async-linear-prepare.ts`) decides which instructions are taken apart and lowers every other one into
 * the current state's body.
 */

import {
  suspendOperand,
  type IrAsyncResumeValue,
  type IrAsyncSpillUpdate,
  type IrAsyncTerminator,
} from "../core/async-plan.js";
import type { SuspensionMark } from "../../shared/contracts/frame-auxiliaries.js";
import {
  asVal,
  collectTerminatorUses,
  collectUses,
  irTypeEquals,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrSlotDef,
  type IrTerminator,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { asAsyncHandlerId, asAsyncStateId } from "../analysis/async-plan.js";
import { Join, Refused, refuse } from "./suspending-state-joins.js";
import { TryRegionGraph, type LabelTargets } from "./suspending-try-regions.js";
import { WriteOrder, writtenSlots } from "./suspending-write-order.js";

export type Resolve = (value: IrValueId) => IrValueId;

/** The cause-specific fields of a suspend terminator. */
export type SuspendCause =
  | { readonly awaited: IrValueId }
  | { readonly cause: "yield"; readonly yielded: IrValueId; readonly mark?: SuspensionMark }
  | { readonly cause: "start"; readonly functionObject: IrValueId };

export interface GraphState {
  readonly id: number;
  readonly body: IrInstr[];
  readonly resume?: IrAsyncResumeValue;
  readonly updates: IrAsyncSpillUpdate[];
  /** (#8137) The handler a throw from the state's body enters. */
  readonly handler?: number;
  terminator?: IrAsyncTerminator;
}

/**
 * (#8137) A `try`'s handler: the states a throw and (a `finally`'s, `returns`) a generator's `return(v)` enter. The
 * return entry exists once a suspension inside the region needs it, so that it is never unreachable.
 */
export interface GraphHandler {
  readonly id: number;
  readonly entry: GraphState;
  readonly returns: boolean;
  returnEntry?: GraphState;
  readonly parent: number | null;
}

export interface StateGraph {
  readonly states: readonly GraphState[];
  readonly handlers: readonly GraphHandler[];
  /** The phi values, which only `updates` define. */
  readonly phis: ReadonlySet<IrValueId>;
  /** The values that hold a slot: their spills have slot storage. */
  readonly slotValues: ReadonlySet<IrValueId>;
  /** One past the highest value the graph allocated (its phis and `switch` tests). */
  readonly valueCount: number;
}

/** What the producer does for the graph. */
export interface StateBodyEmitter {
  /** The suspend `instr` stands for, its operand resolved; null for any other instruction. */
  suspension(instr: IrInstr, resolve: Resolve): SuspendCause | null;
  /** Whether a resumed value may have this type. */
  resumes(type: IrType): boolean;
  /** Whether the graph takes `instr` apart instead of lowering it whole. */
  decomposes(instr: IrInstr): boolean;
  /** A buffer the graph walks, before its instructions; `tailUses` are the values read after its last one. */
  buffer(instrs: readonly IrInstr[], tailUses: readonly IrValueId[]): void;
  /** Lower `instr` into `body`; false refuses the body. */
  instruction(instr: IrInstr, resolve: Resolve, body: IrInstr[]): boolean;
}

/** The control instructions the graph can take apart. */
export const STATE_GRAPH_CONTROL: ReadonlySet<IrInstr["kind"]> = new Set([
  "if",
  "if.stmt",
  "while.loop",
  "for.loop",
  "labeled.block",
  "switch",
  "br.label",
  "early.return",
  "try",
  "throw",
]);

class StateGraphBuilder extends TryRegionGraph {
  build(): void {
    const joins = new Map(this.fn.blocks.map((block) => [block.id, new Join(block.blockArgs)] as const));
    for (const [index, block] of this.fn.blocks.entries()) {
      if (index > 0) this.enter(joins.get(block.id)!);
      this.walk(block.instrs, collectTerminatorUses(block));
      // (#11032) No path reaches the terminator of a block whose every path throws or returns before it.
      if (!this.current) continue;
      const term = block.terminator;
      if (term.kind === "br") this.arrive(this.blockJoin(joins, term.branch.target), term.branch.args);
      else if (term.kind === "br_if") {
        const [ifTrue, ifFalse] = this.branch(term.condition);
        this.moveTo(ifTrue);
        this.arrive(this.blockJoin(joins, term.ifTrue.target), term.ifTrue.args);
        this.moveTo(ifFalse);
        this.arrive(this.blockJoin(joins, term.ifFalse.target), term.ifFalse.args);
      } else this.end(this.completion(term));
    }
  }

  private blockJoin(joins: ReadonlyMap<number, Join>, block: number): Join {
    const join = joins.get(block);
    if (!join || join.entered) refuse();
    return join;
  }

  protected walk(instrs: readonly IrInstr[], tailUses: readonly IrValueId[] = []): void {
    this.emitter.buffer(instrs, tailUses);
    // Only a slot pinned around the buffer has a phi that its writes change: a region inside pins its own.
    const order = this.pins.size > 0 ? new WriteOrder(instrs, tailUses) : undefined;
    for (const [index, instr] of instrs.entries()) {
      if (!this.current) return;
      this.step(instr, this.current);
      if (order && this.current && instr.result !== null) this.keepValue(instr.result, index, order);
    }
  }

  /**
   * (#8714) A later write changes a pinned slot's phi in place, so a `value` that is such a phi, read from the slot or
   * passed on by a join, becomes a copy where a use follows the write.
   */
  private keepValue(value: IrValueId, index: number, order: WriteOrder): void {
    const phi = this.resolve(value);
    const slot = this.pinnedSlot(phi);
    if (slot !== undefined && order.outlivesWrite(value, index, slot)) this.aliases.set(value, this.copyOf(phi));
  }

  private step(instr: IrInstr, state: GraphState): void {
    if (instr.kind === "slot.write") {
      this.writeSlot(instr.slotIndex, this.resolve(instr.value));
      return;
    }
    if (instr.kind === "slot.read") {
      const source = this.slots.get(instr.slotIndex) ?? this.unwritten(instr.slotIndex, state);
      if (instr.result === null || instr.resultType === null) refuse();
      if (!irTypeEquals(instr.resultType, this.slotType(instr.slotIndex))) refuse();
      this.aliases.set(instr.result, source);
      this.slotValues.add(source);
      return;
    }
    const cause = this.emitter.suspension(instr, this.resolve);
    if (cause) this.suspend(instr, cause, state);
    else if (this.emitter.decomposes(instr)) this.control(instr);
    else if (!this.emitter.instruction(instr, this.resolve, state.body)) refuse();
  }

  private suspend(instr: IrInstr, cause: SuspendCause, state: GraphState): void {
    const { result, resultType } = instr;
    if (result === null || resultType === null || !this.emitter.resumes(resultType)) refuse();
    const suspended = (): void => this.suspendTo(state, cause, result, resultType);
    if (instr.kind === "gen.yield" && instr.delegation) this.delegate(instr.delegation, suspended);
    else suspended();
  }

  /** End `state` in a suspend of `cause` and continue in its resumed state, which binds `result`. */
  private suspendTo(state: GraphState, cause: SuspendCause, result: IrValueId, resultType: IrType): void {
    const next = this.newState({ value: result, type: resultType, source: "fulfilled" });
    this.needReturnEntry();
    const terminator: IrAsyncTerminator = {
      kind: "suspend",
      ...cause,
      resume: { state: asAsyncStateId(next.id), value: result },
      rejected:
        this.handler === null ? { kind: "reject" } : { kind: "handler", handler: asAsyncHandlerId(this.handler) },
      live: [],
    };
    if (!isSuspendCarrier(this.typeOf(suspendOperand(terminator)))) refuse();
    state.terminator = terminator;
    this.moveTo(next);
  }

  private control(instr: IrInstr): void {
    switch (instr.kind) {
      case "if":
      case "if.stmt": {
        const [thenTail, elseTail] = instr.kind === "if" ? [[instr.thenValue], [instr.elseValue]] : [[], []];
        const join = new Join(instr.kind === "if" ? [instr.result!] : []);
        const [then, otherwise] = this.branch(instr.cond);
        const slots = new Map(this.slots);
        this.moveTo(then);
        this.walk(instr.then, thenTail);
        this.arrive(join, thenTail);
        this.slots = slots;
        this.moveTo(otherwise);
        this.walk(instr.else, elseTail);
        this.arrive(join, elseTail);
        this.enter(join);
        break;
      }
      case "while.loop":
      case "for.loop":
        this.loop(instr);
        break;
      case "labeled.block": {
        const exit = new Join();
        this.labelled(instr.label, { break: exit }, instr.body);
        this.enter(exit);
        break;
      }
      case "switch":
        this.switchClauses(instr);
        break;
      case "br.label":
        this.leave({ kind: "jump", label: instr.label, mode: instr.mode });
        break;
      case "early.return":
        this.leave({ kind: "return" }, instr.value === null ? undefined : this.resolve(instr.value));
        break;
      case "try":
        this.tryStatement(instr);
        break;
      case "throw":
        this.end({ kind: "reject", reason: this.resolve(instr.value) });
        break;
      default:
        refuse();
    }
  }

  /**
   * A loop, whose head joins the slots it writes. A `while` or `for` tests at its head, a do-while after its body;
   * `continue` goes to the head of a `while`, else to a join before the test (do-while) or the update (`for`).
   */
  private loop(instr: Extract<IrInstr, { kind: "while.loop" | "for.loop" }>): void {
    const update = instr.kind === "for.loop" ? instr.update : [];
    const head = this.loopHead(writtenSlots(instr.cond, instr.body, update));
    const exit = new Join();
    const preTest = instr.kind === "for.loop" || !instr.postCond;
    const latch = instr.kind === "while.loop" && preTest ? head : new Join();
    if (preTest) this.test(instr, exit);
    const updateUses = update.flatMap((step) => collectUses(step, { deep: true }));
    this.labelled(instr.loopLabel, { break: exit, continue: latch }, instr.body, updateUses);
    if (latch instanceof Join) {
      this.enter(latch);
      this.walk(update);
      if (!preTest) this.test(instr, exit);
    }
    this.arrive(head);
    this.enter(exit);
  }

  /** Walk a loop's condition and branch on it, on into the loop or to `exit`, where the walk reaches the branch. */
  private test(instr: Extract<IrInstr, { kind: "while.loop" | "for.loop" }>, exit: Join): void {
    this.walk(instr.cond, [instr.condValue]);
    if (!this.current) return;
    const [body, done] = this.branch(instr.condValue);
    this.moveTo(done);
    this.arrive(exit);
    this.moveTo(body);
  }

  /**
   * Walk `body` with `label` bound to `targets`, then arrive at the `continue` target (or the exit) from its end.
   * `tailUses` are the values read after it: (#8490) a `for`'s update reads the cell its body made.
   */
  private labelled(
    label: IrLabelId | undefined,
    targets: LabelTargets,
    body: readonly IrInstr[],
    tailUses?: readonly IrValueId[],
  ): void {
    if (label !== undefined) this.bindLabel(label, targets);
    this.walk(body, tailUses);
    this.arrive(targets.continue ?? targets.break);
    if (label !== undefined) this.unbindLabel(label);
  }

  /**
   * A `switch` over a numeric discriminant: each test is a strict equality with its literal, in source order, whose
   * edge enters its clause; no match enters the default clause or leaves. A clause that does not `break` falls into the
   * next one.
   */
  private switchClauses(instr: Extract<IrInstr, { kind: "switch" }>): void {
    const disc = this.resolve(instr.disc);
    const numeric = asVal(this.typeOf(disc))?.kind;
    if (numeric !== "f64" && numeric !== "i32") refuse();
    const exit = new Join();
    const clauses = instr.bodies.map(() => new Join());
    for (const [index, test] of instr.tests.entries()) {
      if (test === null) continue;
      if (numeric === "i32" && !Number.isInteger(test)) refuse();
      const matches = this.equals(disc, numeric, test);
      const [match, next] = this.branch(matches);
      this.moveTo(match);
      this.arrive(clauses[index]!);
      this.moveTo(next);
    }
    const fallback = instr.tests.indexOf(null);
    this.arrive(fallback < 0 ? exit : clauses[fallback]!);
    this.bindLabel(instr.breakLabel, { break: exit });
    for (const [index, body] of instr.bodies.entries()) {
      this.enter(clauses[index]!);
      this.walk(body);
      this.arrive(clauses[index + 1] ?? exit);
    }
    this.unbindLabel(instr.breakLabel);
    this.enter(exit);
  }

  /**
   * The terminator that ends the last state: the block's `return`. (#8125) A block that ends `unreachable` after a
   * `throw` has no state left: (#8137) the `throw` ended it in the reject of its value.
   */
  private completion(terminator: Extract<IrTerminator, { kind: "return" | "unreachable" }>): IrAsyncTerminator {
    return terminator.kind === "return" ? this.resolution(terminator.values[0]) : refuse();
  }
}

function isSuspendCarrier(type: IrType): boolean {
  const scalar = asVal(type);
  return (
    scalar?.kind === "externref" ||
    scalar?.kind === "f64" ||
    type.kind === "extern" ||
    (type.kind === "dynamic" && type.tag === undefined)
  );
}

/**
 * The state graph of `fn`, whose value types (`valueTypes`, which the graph extends with its own values) and slots are
 * given; null where some part of it has no plan form.
 */
export function buildStateGraph(
  fn: IrFunction,
  emitter: StateBodyEmitter,
  valueTypes: Map<IrValueId, IrType>,
  slotDefs: ReadonlyMap<number, IrSlotDef>,
): StateGraph | null {
  const builder = new StateGraphBuilder(fn, emitter, valueTypes, slotDefs, fn.valueCount);
  try {
    builder.build();
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
  return builder;
}
