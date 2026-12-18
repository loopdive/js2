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
 * The producer (`async-linear-prepare.ts`) decides which instructions are taken apart and lowers every other one into
 * the current state's body.
 */

import { suspendOperand, type IrAsyncSpillUpdate, type IrAsyncTerminator } from "./core/async-plan.js";
import {
  asVal,
  forEachInstrDeep,
  irTypeEquals,
  irVal,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrSlotDef,
  type IrTerminator,
  type IrType,
  type IrValueId,
} from "./nodes.js";
import { asAsyncStateId } from "./analysis/async-plan.js";

export type Resolve = (value: IrValueId) => IrValueId;

/** The cause-specific fields of a suspend terminator. */
export type SuspendCause =
  | { readonly awaited: IrValueId }
  | { readonly cause: "yield"; readonly yielded: IrValueId }
  | { readonly cause: "start"; readonly functionObject: IrValueId };

export interface GraphState {
  readonly id: number;
  readonly body: IrInstr[];
  readonly resume?: { readonly value: IrValueId; readonly type: IrType };
  readonly updates: IrAsyncSpillUpdate[];
  terminator?: IrAsyncTerminator;
}

export interface StateGraph {
  readonly states: readonly GraphState[];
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
]);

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

class Refused extends Error {}

function refuse(): never {
  throw new Refused();
}

/** The slots `instrs` write, at any depth. */
function writtenSlots(...buffers: (readonly IrInstr[])[]): Set<number> {
  const written = new Set<number>();
  for (const instr of buffers.flat())
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "slot.write") written.add(nested.slotIndex);
    });
  return written;
}

function terminatorUses(terminator: IrTerminator): IrValueId[] {
  switch (terminator.kind) {
    case "return":
      return [...terminator.values];
    case "br":
      return [...terminator.branch.args];
    case "br_if":
      return [terminator.condition, ...terminator.ifTrue.args, ...terminator.ifFalse.args];
    case "unreachable":
      return [];
  }
}

class StateGraphBuilder {
  readonly states: GraphState[] = [];
  readonly phis = new Set<IrValueId>();
  readonly slotValues = new Set<IrValueId>();
  private readonly aliases = new Map<IrValueId, IrValueId>();
  private readonly labels = new Map<IrLabelId, LabelTargets>();
  private current: GraphState | null;
  private slots: SlotValues = new Map();
  /** The value the current state's last `throw` throws: the reject of an `unreachable` block end. */
  private thrown: IrValueId | undefined;
  readonly resolve: Resolve = (value) => {
    let current = value;
    const visited = new Set<IrValueId>();
    while (this.aliases.has(current)) {
      if (visited.has(current)) return value;
      visited.add(current);
      current = this.aliases.get(current)!;
    }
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
    const joins = new Map(this.fn.blocks.map((block) => [block.id, new Join(block.blockArgs)] as const));
    for (const [index, block] of this.fn.blocks.entries()) {
      if (index > 0) this.enter(joins.get(block.id)!);
      this.walk(block.instrs, terminatorUses(block.terminator));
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

  private newState(resume?: GraphState["resume"]): GraphState {
    const state: GraphState = { id: this.states.length, body: [], updates: [], ...(resume ? { resume } : {}) };
    this.states.push(state);
    return state;
  }

  private fresh(type: IrType): IrValueId {
    const value = this.valueCount++ as IrValueId;
    this.valueTypes.set(value, type);
    return value;
  }

  /** Continue in `state`, which the slots of the current point reach. */
  private moveTo(state: GraphState): void {
    this.current = state;
    this.thrown = undefined;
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
      const source = this.resolve(instr.value);
      if (!irTypeEquals(this.typeOf(source), this.slotType(instr.slotIndex))) refuse();
      this.slots.set(instr.slotIndex, source);
      this.slotValues.add(source);
      return;
    }
    if (instr.kind === "slot.read") {
      const source = this.slots.get(instr.slotIndex);
      if (source === undefined || instr.result === null || instr.resultType === null) refuse();
      if (!irTypeEquals(instr.resultType, this.slotType(instr.slotIndex))) refuse();
      this.aliases.set(instr.result, source);
      this.slotValues.add(source);
      return;
    }
    const cause = this.emitter.suspension(instr, this.resolve);
    if (cause) this.suspend(instr, cause, state);
    else if (this.emitter.decomposes(instr)) this.control(instr);
    else {
      if (instr.kind === "throw") this.thrown = this.resolve(instr.value);
      if (!this.emitter.instruction(instr, this.resolve, state.body)) refuse();
    }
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
    const next = this.newState({ value: result, type: resultType });
    const terminator: IrAsyncTerminator = {
      kind: "suspend",
      ...cause,
      resume: { state: asAsyncStateId(next.id), value: result },
      rejected: { kind: "reject" },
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
        this.arrive(this.labels.get(instr.label)?.[instr.mode] ?? refuse());
        break;
      case "early.return":
        this.current!.terminator = this.resolution(instr.value ?? undefined);
        this.current = null;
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
    if (label !== undefined) this.labels.set(label, targets);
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
      const literal = this.fresh(irVal({ kind: numeric }));
      const matches = this.fresh(irVal({ kind: "i32" }));
      for (const compare of [
        { kind: "const", value: { kind: numeric, value: test }, result: literal, resultType: irVal({ kind: numeric }) },
        {
          kind: "binary",
          op: `${numeric}.eq`,
          lhs: disc,
          rhs: literal,
          result: matches,
          resultType: irVal({ kind: "i32" }),
        },
      ] as IrInstr[])
        if (!this.emitter.instruction(compare, this.resolve, this.current!.body)) refuse();
      const [match, next] = this.branch(matches);
      this.moveTo(match);
      this.arrive(clauses[index]!);
      this.moveTo(next);
    }
    const fallback = instr.tests.indexOf(null);
    this.arrive(fallback < 0 ? exit : clauses[fallback]!);
    this.labels.set(instr.breakLabel, { break: exit });
    for (const [index, body] of instr.bodies.entries()) {
      this.enter(clauses[index]!);
      this.walk(body);
      this.arrive(clauses[index + 1] ?? exit);
    }
    this.labels.delete(instr.breakLabel);
    this.enter(exit);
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

  /** A fresh state that the current one reaches, with a phi for each slot of `written` it holds. */
  private loopHead(written: ReadonlySet<number>): LoopHead {
    const state = this.newState();
    const phis = new Map<number, IrValueId>();
    for (const slot of written) {
      if (this.slots.has(slot)) phis.set(slot, this.slotPhi(slot));
    }
    const head = { state, phis };
    this.arrive(head);
    this.moveTo(state);
    phis.forEach((phi, slot) => this.slots.set(slot, phi));
    return head;
  }

  /**
   * Continue after `join`: nowhere without arrivals; in the one arriving state; else in a fresh state, where a slot or
   * carried value that differs between arrivals is a phi (a carried value is its own phi) and a slot some arrival does
   * not hold is unknown.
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
    for (const [slot, value] of first.slots) {
      const held = join.arrivals.map((arrival) => arrival.slots.get(slot));
      if (held.some((other) => other === undefined)) continue;
      if (held.every((other) => other === value)) {
        slots.set(slot, value);
        continue;
      }
      const phi = this.slotPhi(slot);
      slots.set(slot, phi);
      phiOf.set(phi, (arrival) => arrival.slots.get(slot)!);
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
   * The terminator that ends the last state: the block's `return`, or (#8125) where the block ends `unreachable` after
   * a `throw`, whose helper call never returns, the reject of the value it throws.
   */
  private completion(terminator: Extract<IrTerminator, { kind: "return" | "unreachable" }>): IrAsyncTerminator {
    if (terminator.kind === "return") return this.resolution(terminator.values[0]);
    return this.thrown === undefined ? refuse() : { kind: "reject", reason: this.thrown };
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
