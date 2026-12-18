// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8128) The state graph of a suspending body: its blocks and the structured control instructions it takes apart
 * (`if`, loops, labelled blocks, `switch`, `break`/`continue`, `return`) become plan states joined by `goto` and
 * `branch`, and each suspension ends a state whose successor binds the resumed value.
 *
 * A slot has no storage of its own in a plan: the graph tracks the value each slot holds at every point. Where edges
 * that hold different values meet, the joined state gets a phi: a fresh value that each arriving `goto` writes through
 * its state's `updates`. A loop head's phis are fixed before its body (every slot the loop writes), so its back edges
 * write them as they arrive; a forward join's are known once all its arrivals are. Only `goto` states carry updates,
 * so that a branch's edges never share one. The same mechanism joins a block's arguments and a value `if`'s result.
 *
 * (#8137) A `throw` ends its state in the reject of its value. A `try` protects its states with handlers: a throw inside it enters the `catch` or `finally` entry, and a
 * generator's `return(v)` at a resume inside it enters the `finally`'s return entry. A handler entry sees the slots of
 * every point inside the region, so the slots the region writes are pinned to a phi at its head, and each write of
 * one inside the region ends its state in a `goto` that updates the phi. A `finally` is a join whose carried values
 * are the completion record (a code and a value): every way into it (normal end, `return`, `break`/`continue` past it,
 * a throw, a `return(v)`) arrives with its own code, and after the `finally` body the code selects the continuation.
 *
 * (#8139) A `yield*`'s yield of its inner iterator's result object (`gen.delegate`) is protected by a handler of its
 * own, whose entry and return entry deliver `throw(e)` and `return(v)` to the inner iterator instead of the generator.
 *
 * The producer (`async-linear-prepare.ts`) decides which instructions are taken apart and lowers every other one into
 * the current state's body.
 */

import {
  suspendOperand,
  type IrAsyncResumeValue,
  type IrAsyncSpillUpdate,
  type IrAsyncTerminator,
} from "./core/async-plan.js";
import {
  asVal,
  collectTerminatorUses,
  forEachInstrDeep,
  irTypeEquals,
  irVal,
  type IrFunction,
  type IrInstr,
  type IrConst,
  type IrInstrGenDelegate,
  type IrInstrTry,
  type IrLabelId,
  type IrSlotDef,
  type IrTerminator,
  type IrType,
  type IrValueId,
} from "./nodes.js";
import { asAsyncHandlerId, asAsyncStateId } from "./analysis/async-plan.js";
import { stateSlotsOf } from "./analysis/effects.js";
import { RESUME_MODE } from "../shared/contracts/frame-auxiliaries.js";

export type Resolve = (value: IrValueId) => IrValueId;

/** The cause-specific fields of a suspend terminator. */
export type SuspendCause =
  | { readonly awaited: IrValueId }
  | { readonly cause: "yield"; readonly yielded: IrValueId; readonly delegated?: true }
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
  "gen.delegate",
]);

const I32 = irVal({ kind: "i32" });
/** The type of a thrown value, a `return(v)`'s value and a completion record's value. */
const EXTERNREF = irVal({ kind: "externref" });

type SlotValues = Map<number, IrValueId>;

interface Arrival {
  readonly state: GraphState;
  readonly slots: SlotValues;
  readonly carried: readonly IrValueId[];
}

/** A state whose arrivals are all known before it is entered; `carried` are the values its arrivals pass. */
class Join {
  readonly arrivals: Arrival[] = [];
  entered = false;
  constructor(readonly carried: readonly IrValueId[] = []) {}
}

/** A loop's first state, whose phis (slot → phi) its back edges write. */
interface LoopHead {
  readonly state: GraphState;
  readonly phis: ReadonlyMap<number, IrValueId>;
}

type Target = Join | LoopHead;

interface LabelTargets {
  readonly break: Target;
  readonly continue?: Target;
}

/** A bound label: its targets, and the number of `finally` blocks around its statement. */
interface BoundLabel extends LabelTargets {
  readonly finallies: number;
}

/** (#8137) How a `try` block or its `catch` is left: the continuation a `finally` resumes after its body. */
type Exit = { readonly kind: "normal" } | { readonly kind: "throw" } | Departure;
/** A `return`, or a `break`/`continue` to a label. */
type Departure =
  | { readonly kind: "return" }
  | { readonly kind: "jump"; readonly label: IrLabelId; readonly mode: "break" | "continue" };

/**
 * (#8137) A `finally` block: its handler, and a join whose carried values are the completion record, its exit's code
 * and value.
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

class Refused extends Error {}

function refuse(): never {
  throw new Refused();
}

/** The slots `instrs` write, at any depth, (#8139) also those an instruction writes without a `slot.write`. */
function writtenSlots(...buffers: (readonly IrInstr[])[]): Set<number> {
  const written = new Set<number>();
  for (const instr of buffers.flat())
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "slot.write") written.add(nested.slotIndex);
      for (const slot of stateSlotsOf(nested)) written.add(slot);
    });
  return written;
}

class StateGraphBuilder {
  readonly states: GraphState[] = [];
  readonly handlers: GraphHandler[] = [];
  readonly phis = new Set<IrValueId>();
  readonly slotValues = new Set<IrValueId>();
  private readonly aliases = new Map<IrValueId, IrValueId>();
  private readonly labels = new Map<IrLabelId, BoundLabel>();
  private current: GraphState | null;
  private slots: SlotValues = new Map();
  /** (#8137) The handler of the states created now. */
  private handler: number | undefined;
  /** (#8137) The slots pinned to a phi inside the current protected region. */
  private pins: ReadonlyMap<number, IrValueId> = new Map();
  /** (#8137) The `finally` blocks around the current point, innermost last. */
  private readonly finallies: Finally[] = [];
  /** (#8137) The slots the body reads. */
  private readonly readSlots = new Set<number>();
  /**
   * (#8139) The slots a loop or a protected region writes that its head does not hold: where the walk does not hold
   * one, a read may see a write no phi joins.
   */
  private readonly unjoined = new Set<number>();
  readonly resolve: Resolve = (value) => {
    let current = value;
    for (let next = this.aliases.get(current); next !== undefined; next = this.aliases.get(current)) current = next;
    return current;
  };

  constructor(
    private readonly fn: IrFunction,
    private readonly emitter: StateBodyEmitter,
    private readonly valueTypes: Map<IrValueId, IrType>,
    private readonly slotDefs: ReadonlyMap<number, IrSlotDef>,
    public valueCount: number,
  ) {
    this.current = this.newState();
  }

  build(): void {
    for (const block of this.fn.blocks)
      for (const instr of block.instrs)
        forEachInstrDeep(instr, (nested) => {
          if (nested.kind === "slot.read") this.readSlots.add(nested.slotIndex);
        });
    const joins = new Map(this.fn.blocks.map((block) => [block.id, new Join(block.blockArgs)] as const));
    for (const [index, block] of this.fn.blocks.entries()) {
      if (index > 0) this.enter(joins.get(block.id)!);
      this.walk(block.instrs, collectTerminatorUses(block));
      const term = block.terminator;
      if (term.kind === "br") this.arrive(this.blockJoin(joins, term.branch.target), term.branch.args);
      else if (term.kind === "br_if") {
        const [ifTrue, ifFalse] = this.branch(term.condition);
        this.moveTo(ifTrue);
        this.arrive(this.blockJoin(joins, term.ifTrue.target), term.ifTrue.args);
        this.moveTo(ifFalse);
        this.arrive(this.blockJoin(joins, term.ifFalse.target), term.ifFalse.args);
      } else if (this.current) this.current.terminator = this.completion(term);
      this.current = null;
    }
  }

  private newState(resume?: IrAsyncResumeValue, handler = this.handler): GraphState {
    const state: GraphState = {
      id: this.states.length,
      body: [],
      updates: [],
      ...(resume ? { resume } : {}),
      ...(handler === undefined ? {} : { handler }),
    };
    this.states.push(state);
    return state;
  }

  /** Lower a synthesized instruction into `state`'s body. */
  private emit(instr: IrInstr, state = this.current!): void {
    if (!this.emitter.instruction(instr, this.resolve, state.body)) refuse();
  }

  private constant(value: IrConst, type: IrType, state?: GraphState): IrValueId {
    const result = this.fresh(type);
    this.emit({ kind: "const", value, result, resultType: type }, state);
    return result;
  }

  /** The default of `slot`'s type, defined in `state`. */
  private slotDefault(slot: number, state: GraphState): IrValueId {
    const type = this.slotType(slot);
    const kind = asVal(type)?.kind;
    if (kind === "externref") return this.constant({ kind: "null", ty: type }, type, state);
    return kind === "f64" || kind === "i32" ? this.constant({ kind, value: 0 }, type, state) : refuse();
  }

  /** Whether `value` equals the integer `test` of its numeric type, as a fresh i32. */
  private equals(value: IrValueId, numeric: "i32" | "f64", test: number): IrValueId {
    const literal = this.constant({ kind: numeric, value: test }, irVal({ kind: numeric }));
    const result = this.fresh(I32);
    this.emit({ kind: "binary", op: `${numeric}.eq`, lhs: value, rhs: literal, result, resultType: I32 });
    return result;
  }

  private fresh(type: IrType): IrValueId {
    const value = this.valueCount++ as IrValueId;
    this.valueTypes.set(value, type);
    return value;
  }

  /** Continue in `state`, which the slots of the current point reach. */
  private moveTo(state: GraphState): void {
    this.current = state;
  }

  private blockJoin(joins: ReadonlyMap<number, Join>, block: number): Join {
    const join = joins.get(block);
    if (!join || join.entered) refuse();
    return join;
  }

  private walk(instrs: readonly IrInstr[], tailUses: readonly IrValueId[] = []): void {
    this.emitter.buffer(instrs, tailUses);
    for (const instr of instrs) {
      if (!this.current) return;
      this.step(instr, this.current);
    }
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

  /** Hold `source` in `slot`; (#8137) a pinned slot's phi is updated at once, in a `goto` to a fresh state. */
  private writeSlot(slot: number, source: IrValueId): void {
    if (!irTypeEquals(this.typeOf(source), this.slotType(slot))) refuse();
    this.slotValues.add(source);
    const pin = this.pins.get(slot);
    if (pin === undefined) {
      this.slots.set(slot, source);
      return;
    }
    const next = this.newState();
    this.jump(this.current!, next, [[pin, source]]);
    this.moveTo(next);
  }

  private typeOf(value: IrValueId): IrType {
    return this.valueTypes.get(value) ?? refuse();
  }

  private slotType(index: number): IrType {
    const slot = this.slotDefs.get(index);
    return slot ? irVal(slot.type) : refuse();
  }

  private suspend(instr: IrInstr, cause: SuspendCause, state: GraphState): void {
    const { result, resultType } = instr;
    if (result === null || resultType === null || !this.emitter.resumes(resultType)) refuse();
    this.suspendTo(state, cause, result, resultType);
  }

  /** End `state` in a suspend of `cause` and continue in its resumed state, which binds `result`. */
  private suspendTo(state: GraphState, cause: SuspendCause, result: IrValueId, resultType: IrType): void {
    const next = this.newState({ value: result, type: resultType, source: "fulfilled" });
    this.returnEntryAt(this.handler);
    const terminator: IrAsyncTerminator = {
      kind: "suspend",
      ...cause,
      resume: { state: asAsyncStateId(next.id), value: result },
      rejected:
        this.handler === undefined ? { kind: "reject" } : { kind: "handler", handler: asAsyncHandlerId(this.handler) },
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
      case "gen.delegate":
        this.delegate(instr);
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
    this.labelled(instr.loopLabel, { break: exit, continue: latch }, instr.body);
    if (latch instanceof Join) {
      this.enter(latch);
      this.walk(update);
      if (!preTest) this.test(instr, exit);
    }
    this.arrive(head);
    this.enter(exit);
  }

  /** Walk a loop's condition and branch on it: on into the loop, or to `exit`. */
  private test(instr: Extract<IrInstr, { kind: "while.loop" | "for.loop" }>, exit: Join): void {
    this.walk(instr.cond, [instr.condValue]);
    const [body, done] = this.branch(instr.condValue);
    this.moveTo(done);
    this.arrive(exit);
    this.moveTo(body);
  }

  /** Walk `body` with `label` bound to `targets`, then arrive at the `continue` target (or the exit) from its end. */
  private labelled(label: IrLabelId | undefined, targets: LabelTargets, body: readonly IrInstr[]): void {
    if (label !== undefined) this.bindLabel(label, targets);
    this.walk(body);
    this.arrive(targets.continue ?? targets.break);
    if (label !== undefined) this.labels.delete(label);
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
    this.labels.delete(instr.breakLabel);
    this.enter(exit);
  }

  private bindLabel(label: IrLabelId, targets: LabelTargets): void {
    this.labels.set(label, { ...targets, finallies: this.finallies.length });
  }

  /**
   * (#8137) A `try`: its block, then its `catch` (entered with the thrown value in its binding's slot), protected by a
   * handler each; a `finally` joins every way out of both, then continues as its completion record selects.
   */
  private tryStatement(instr: IrInstrTry): void {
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
  private delegate(instr: IrInstrGenDelegate): void {
    const outer = this.handler;
    const handler = this.newHandler(outer, true);
    const returnEntry = this.handlerEntry("returned", outer);
    handler.returnEntry = returnEntry;
    const slots = this.slots;
    this.handler = handler.id;
    const yielded = this.resolve(instr.operand);
    this.suspendTo(this.current!, { cause: "yield", yielded, delegated: true }, this.fresh(EXTERNREF), EXTERNREF);
    this.handler = outer;
    const exit = new Join();
    const entries = [
      [this.current!, RESUME_MODE.next],
      [handler.entry, RESUME_MODE.throw],
      [returnEntry, RESUME_MODE.return],
    ] as const;
    for (const [entry, mode] of entries) {
      this.writeSlot(instr.receivedSlot, this.enterHandler(entry, slots));
      this.writeSlot(instr.modeSlot, this.constant({ kind: "i32", value: mode }, I32));
      this.arrive(exit);
    }
    this.enter(exit);
  }

  /** A handler of the region inside `parent`'s, whose entries bind the thrown value or (`returns`) `return(v)`'s. */
  private newHandler(parent: number | undefined, returns: boolean): GraphHandler {
    if (!this.emitter.resumes(EXTERNREF)) refuse();
    const handler: GraphHandler = {
      id: this.handlers.length,
      entry: this.handlerEntry("rejected", parent),
      returns,
      parent: parent ?? null,
    };
    this.handlers.push(handler);
    return handler;
  }

  private handlerEntry(source: IrAsyncResumeValue["source"], handler: number | undefined): GraphState {
    return this.newState({ value: this.fresh(EXTERNREF), type: EXTERNREF, source }, handler);
  }

  /** The return entry of the innermost handler around `handler`'s region (inclusive) that `returns`, made on demand. */
  private returnEntryAt(handler: number | undefined): void {
    for (let cursor = handler; cursor !== undefined; ) {
      const current = this.handlers[cursor]!;
      if (current.returns) {
        current.returnEntry ??= this.handlerEntry("returned", current.parent ?? undefined);
        return;
      }
      cursor = current.parent ?? undefined;
    }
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

  /** (#8137) A `return` or a `break`/`continue`: through the innermost `finally` it leaves, if any. */
  private leave(exit: Departure, value?: IrValueId): void {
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

  private end(terminator: IrAsyncTerminator): void {
    this.current!.terminator = terminator;
    this.current = null;
  }

  /** End the current state in a branch on `condition` to two fresh states, which inherit its slots. */
  private branch(condition: IrValueId): [GraphState, GraphState] {
    const value = this.resolve(condition);
    if (asVal(this.typeOf(value))?.kind !== "i32") refuse();
    const [ifTrue, ifFalse] = [this.newState(), this.newState()];
    this.current!.terminator = {
      kind: "branch",
      condition: value,
      ifTrue: asAsyncStateId(ifTrue.id),
      ifFalse: asAsyncStateId(ifFalse.id),
    };
    this.current = null;
    return [ifTrue, ifFalse];
  }

  /** End the current state's path at `target`, passing `carried` to a join's carried values. */
  private arrive(target: Target, carried: readonly IrValueId[] = []): void {
    const state = this.current;
    if (!state) return;
    this.current = null;
    if (target instanceof Join) {
      target.arrivals.push({ state, slots: new Map(this.slots), carried: carried.map(this.resolve) });
      return;
    }
    const writes = [...target.phis].map(([slot, phi]) => [phi, this.slots.get(slot) ?? refuse()] as const);
    this.jump(state, target.state, writes);
  }

  /**
   * End `state` in a `goto` to `target` whose updates write each phi (`[phi, value]`) that changes. The updates of one
   * state run in order, so a phi that another write of the edge reads (a swap) is first copied to a phi of a state in
   * between.
   */
  private jump(state: GraphState, target: GraphState, writes: readonly (readonly [IrValueId, IrValueId])[]): void {
    const changed = writes.filter(([phi, value]) => phi !== value);
    const targets = new Set(changed.map(([phi]) => phi));
    const read = new Set(changed.filter(([, value]) => targets.has(value)).map(([, value]) => value));
    if (read.size) {
      const between = this.newState();
      const copies = new Map([...read].map((value) => [value, this.newPhi(this.typeOf(value))] as const));
      this.jump(
        state,
        between,
        [...copies].map(([value, copy]) => [copy, value] as const),
      );
      this.jump(
        between,
        target,
        changed.map(([phi, value]) => [phi, copies.get(value) ?? value] as const),
      );
      return;
    }
    state.updates.push(...changed.map(([phi, value]) => ({ target: phi, value })));
    state.terminator = { kind: "goto", target: asAsyncStateId(target.id) };
  }

  private newPhi(type: IrType): IrValueId {
    const phi = this.fresh(type);
    this.phis.add(phi);
    return phi;
  }

  /** A phi of `slot`, whose spill has slot storage. */
  private slotPhi(slot: number): IrValueId {
    const phi = this.newPhi(this.slotType(slot));
    this.slotValues.add(phi);
    return phi;
  }

  /**
   * (#8139) A slot no write has reached on the walk's path holds its type's default, as an unwritten local does,
   * defined in `state`; one a loop or a protected region may have written ({@link unjoined}) refuses.
   */
  private unwritten(slot: number, state: GraphState): IrValueId {
    if (this.unjoined.has(slot)) refuse();
    const value = this.slotDefault(slot, state);
    this.slots.set(slot, value);
    return value;
  }

  /** A fresh state that the current one reaches, with a phi for each slot of `written` it holds. */
  private loopHead(written: ReadonlySet<number>): LoopHead {
    const state = this.newState();
    const phis = new Map<number, IrValueId>();
    for (const slot of written) {
      if (!this.slots.has(slot)) this.unjoined.add(slot);
      else if (!this.pins.has(slot)) phis.set(slot, this.slotPhi(slot));
    }
    const head = { state, phis };
    this.arrive(head);
    this.moveTo(state);
    phis.forEach((phi, slot) => this.slots.set(slot, phi));
    return head;
  }

  /**
   * Continue after `join`: nowhere without arrivals; in the one arriving state; else in a fresh state, where a slot or
   * carried value that differs between arrivals is a phi (a carried value is its own phi). (#8137) A slot the body
   * reads that some arrival does not hold has, on that arrival, its type's default, as an unwritten local does.
   */
  private enter(join: Join): void {
    join.entered = true;
    const [first, ...others] = join.arrivals;
    if (!first) {
      this.current = null;
      return;
    }
    if (!others.length) {
      join.carried.forEach((value, index) => this.aliases.set(value, first.carried[index]!));
      this.slots = first.slots;
      this.moveTo(first.state);
      return;
    }
    const state = this.newState();
    const phiOf = new Map<IrValueId, (arrival: Arrival) => IrValueId>();
    const slots: SlotValues = new Map();
    for (const slot of new Set(join.arrivals.flatMap((arrival) => [...arrival.slots.keys()]))) {
      const [value, ...held] = join.arrivals.map((arrival) => arrival.slots.get(slot));
      if (value !== undefined && held.every((other) => other === value)) {
        slots.set(slot, value);
        continue;
      }
      if (!this.readSlots.has(slot)) continue;
      const phi = this.slotPhi(slot);
      slots.set(slot, phi);
      phiOf.set(phi, (arrival) => arrival.slots.get(slot) ?? this.slotDefault(slot, arrival.state));
    }
    join.carried.forEach((target, index) => {
      const value = first.carried[index]!;
      if (join.arrivals.every((arrival) => arrival.carried[index] === value)) this.aliases.set(target, value);
      else {
        this.phis.add(target);
        phiOf.set(target, (arrival) => arrival.carried[index]!);
      }
    });
    for (const arrival of join.arrivals)
      this.jump(
        arrival.state,
        state,
        [...phiOf].map(([phi, held]) => [phi, held(arrival)] as const),
      );
    this.slots = slots;
    this.moveTo(state);
  }

  /**
   * The terminator that ends the last state: the block's `return`. (#8125) A block that ends `unreachable` after a
   * `throw` has no state left: (#8137) the `throw` ended it in the reject of its value.
   */
  private completion(terminator: Extract<IrTerminator, { kind: "return" | "unreachable" }>): IrAsyncTerminator {
    return terminator.kind === "return" ? this.resolution(terminator.values[0]) : refuse();
  }

  /** The return completion with `returned`, a value of the result type, or with none where the body has no result. */
  private resolution(returned: IrValueId | undefined): IrAsyncTerminator {
    if ((returned === undefined) !== (this.fn.resultTypes.length === 0)) refuse();
    if (returned === undefined) return { kind: "resolve" };
    const value = this.resolve(returned);
    return irTypeEquals(this.typeOf(value), this.fn.resultTypes[0]!) ? { kind: "resolve", value } : refuse();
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
