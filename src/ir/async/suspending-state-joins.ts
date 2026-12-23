// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8128) The states, slots and joins of a suspending body's state graph (`suspending-state-graph.ts`).
 *
 * A slot has no storage of its own in a plan: the graph tracks the value each slot holds at every point. Where edges
 * that hold different values meet, the joined state gets a phi: a fresh value that each arriving `goto` writes through
 * its state's `updates`. A loop head's phis are fixed before its body (every slot the loop writes), so its back edges
 * write them as they arrive; a forward join's are known once all its arrivals are. Only `goto` states carry updates,
 * so that a branch's edges never share one. The same mechanism joins a block's arguments and a value `if`'s result.
 */

import type { IrAsyncResumeValue, IrAsyncTerminator } from "../core/async-plan.js";
import {
  asVal,
  forEachInstrDeep,
  irTypeEquals,
  irVal,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrSlotDef,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { asAsyncStateId } from "../analysis/async-plan.js";
import { stateSlotsOf } from "../analysis/effects.js";
import type { GraphState, Resolve, StateBodyEmitter } from "./suspending-state-graph.js";

export const I32 = irVal({ kind: "i32" });

export type SlotValues = Map<number, IrValueId>;

interface Arrival {
  readonly state: GraphState;
  readonly slots: SlotValues;
  readonly carried: readonly IrValueId[];
}

/** A state whose arrivals are all known before it is entered; `carried` are the values its arrivals pass. */
export class Join {
  readonly arrivals: Arrival[] = [];
  entered = false;
  constructor(readonly carried: readonly IrValueId[] = []) {}
}

/** A loop's first state, whose phis (slot → phi) its back edges write. */
interface LoopHead {
  readonly state: GraphState;
  readonly phis: ReadonlyMap<number, IrValueId>;
}

export type Target = Join | LoopHead;

export class Refused extends Error {}

export function refuse(): never {
  throw new Refused();
}

/** The slots `instrs` write, at any depth, (#8139) also those an instruction writes without a `slot.write`. */
export function writtenSlots(...buffers: (readonly IrInstr[])[]): Set<number> {
  const written = new Set<number>();
  for (const instr of buffers.flat())
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "slot.write") written.add(nested.slotIndex);
      for (const slot of stateSlotsOf(nested)) written.add(slot);
    });
  return written;
}

export abstract class StateGraphCore {
  readonly states: GraphState[] = [];
  readonly phis = new Set<IrValueId>();
  readonly slotValues = new Set<IrValueId>();
  protected readonly aliases = new Map<IrValueId, IrValueId>();
  protected current: GraphState | null;
  protected slots: SlotValues = new Map();
  /** (#8137) The handler of the states created now; null outside every protected region. */
  protected handler: number | null = null;
  /** (#8137) The slots pinned to a phi inside the current protected region. */
  protected pins: ReadonlyMap<number, IrValueId> = new Map();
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
    protected readonly fn: IrFunction,
    protected readonly emitter: StateBodyEmitter,
    private readonly valueTypes: Map<IrValueId, IrType>,
    private readonly slotDefs: ReadonlyMap<number, IrSlotDef>,
    public valueCount: number,
  ) {
    for (const block of fn.blocks)
      for (const instr of block.instrs)
        forEachInstrDeep(instr, (nested) => {
          if (nested.kind === "slot.read") this.readSlots.add(nested.slotIndex);
        });
    this.current = this.newState();
  }

  /** A fresh state, protected by `handler` (the current one unless given; null: none). */
  protected newState(resume?: IrAsyncResumeValue, handler: number | null = this.handler): GraphState {
    const state: GraphState = {
      id: this.states.length,
      body: [],
      updates: [],
      ...(resume ? { resume } : {}),
      ...(handler === null ? {} : { handler }),
    };
    this.states.push(state);
    return state;
  }

  /** Lower a synthesized instruction into `state`'s body. */
  private emit(instr: IrInstr, state = this.current!): void {
    if (!this.emitter.instruction(instr, this.resolve, state.body)) refuse();
  }

  protected constant(value: IrConst, type: IrType, state?: GraphState): IrValueId {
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
  protected equals(value: IrValueId, numeric: "i32" | "f64", test: number): IrValueId {
    const literal = this.constant({ kind: numeric, value: test }, irVal({ kind: numeric }));
    const result = this.fresh(I32);
    this.emit({ kind: "binary", op: `${numeric}.eq`, lhs: value, rhs: literal, result, resultType: I32 });
    return result;
  }

  protected fresh(type: IrType): IrValueId {
    const value = this.valueCount++ as IrValueId;
    this.valueTypes.set(value, type);
    return value;
  }

  /** Continue in `state`, which the slots of the current point reach. */
  protected moveTo(state: GraphState): void {
    this.current = state;
  }

  /**
   * Hold `source` in `slot`; (#8137) a pinned slot's phi is updated at once, in a `goto` to a fresh state. (#8714) A
   * later write changes such a phi in place, so a slot that is not pinned holds a copy of one.
   */
  protected writeSlot(slot: number, source: IrValueId): void {
    if (!irTypeEquals(this.typeOf(source), this.slotType(slot))) refuse();
    this.slotValues.add(source);
    const pin = this.pins.get(slot);
    if (pin !== undefined) this.assign(pin, source);
    else this.slots.set(slot, this.isPinned(source) ? this.copyOf(slot, source) : source);
  }

  /** Whether `value` is the phi of a slot pinned here. */
  protected isPinned(value: IrValueId): boolean {
    return [...this.pins.values()].includes(value);
  }

  /** A copy of the phi `source`, of the type of `slot`, that later writes of the phi do not change. */
  protected copyOf(slot: number, source: IrValueId): IrValueId {
    const copy = this.slotPhi(slot);
    this.assign(copy, source);
    return copy;
  }

  /** Update `phi` to `source` and continue in a fresh state. */
  private assign(phi: IrValueId, source: IrValueId): void {
    const next = this.newState();
    this.jump(this.current!, next, [[phi, source]]);
    this.moveTo(next);
  }

  protected typeOf(value: IrValueId): IrType {
    return this.valueTypes.get(value) ?? refuse();
  }

  protected slotType(index: number): IrType {
    const slot = this.slotDefs.get(index);
    return slot ? irVal(slot.type) : refuse();
  }

  protected end(terminator: IrAsyncTerminator): void {
    this.current!.terminator = terminator;
    this.current = null;
  }

  /** End the current state in a branch on `condition` to two fresh states, which inherit its slots. */
  protected branch(condition: IrValueId): [GraphState, GraphState] {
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
  protected arrive(target: Target, carried: readonly IrValueId[] = []): void {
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
  protected unwritten(slot: number, state: GraphState): IrValueId {
    if (this.unjoined.has(slot)) refuse();
    const value = this.slotDefault(slot, state);
    this.slots.set(slot, value);
    return value;
  }

  /** A fresh state that the current one reaches, with a phi for each slot of `written` it holds. */
  protected loopHead(written: ReadonlySet<number>): LoopHead {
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
  protected enter(join: Join): void {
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

  /** The return completion with `returned`, a value of the result type, or with none where the body has no result. */
  protected resolution(returned: IrValueId | undefined): IrAsyncTerminator {
    if ((returned === undefined) !== (this.fn.resultTypes.length === 0)) refuse();
    if (returned === undefined) return { kind: "resolve" };
    const value = this.resolve(returned);
    return irTypeEquals(this.typeOf(value), this.fn.resultTypes[0]!) ? { kind: "resolve", value } : refuse();
  }
}
