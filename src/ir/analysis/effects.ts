// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2134 — the IR effect model: ONE source of truth for "what does an
// instruction read/write/keep-alive", consumed by every pass that makes a
// decision based on effects:
//
//   - the emission scheduler (`lower.ts` anchor pass) — may a single-use def
//     be deferred to its use site, or must it anchor at def position?
//   - dead-code elimination (`passes/dead-code.ts`) — may an unused result's
//     instruction be dropped?
//   - the schedule verifier (#2134 slice 2, `verifyEmissionSchedule` below) —
//     did the scheduler's output preserve program order for conflicting ops?
//   - future consumers: the #2135 capability table and the #2856 selector
//     arms may consult effect facets; neither imports this file's consumers
//     (this imports only the IR core and its own two tables).
//
// One table (`ownEffectsOf`) answers all of them (#9052): a new instruction kind is a compile error there (`never`),
// and a full barrier that is always kept until it is classified. What a `call` does is what it carries (#9857,
// `call-effects.ts`); the runtime operations that run no code of the program are in `runtime-operations.ts`.
//
// Slots are Wasm locals of the current function: nothing but `slot.write`
// (and the loop headers that own dedicated slot indices) can modify them —
// calls cannot reach another function's locals, and mutable closure captures
// go through refcells. That keeps slot conflicts precise per index, which
// matters because `slot.read` is by far the most common deferred read.

import { forEachNestedBuffer, type IrInstr, type IrInstrIf, type IrValueId } from "../core/nodes.js";
import { hasNestedBuffers } from "../core/node-questions.js";
import { RUN_TIME_ABORT_INTRINSICS } from "../core/intrinsics.js";
import {
  bufferMemory,
  fieldMemory,
  globalMemory,
  joinMemory,
  memoryOf,
  addressedMemory,
  memoryOverlaps,
  NO_MEMORY,
  touchesMemory,
  type IrMemory,
} from "./memory-kinds.js";
import { closedOperation } from "./runtime-operations.js";

/**
 * Per-instruction effect summary. (#1982 introduced this as `SchedFx`,
 * private to lower.ts; #2134 slice 1 moved it here verbatim and added the
 * `control` facet.)
 */
export interface IrEffects {
  /** The mutable memory it reads (struct fields, globals, vec elements, host objects). */
  reads: IrMemory;
  /** The memory it writes; `"any"` if it may run code the IR does not see (calls, iterator advance). */
  writes: IrMemory;
  /** Throw / await / async completion / jump: a barrier for everything that touches memory, and never dropped. */
  control: boolean;
  /** May throw or end the program: kept, and in order with what the code that catches it can see. */
  throws: boolean;
  /** Creates an object with an identity of its own, so that a second one cannot stand for the first. */
  creates: boolean;
  /** Touches statically-unknown slots (raw.wasm may local.set; gen.* use func-level slots). */
  allSlots: boolean;
  readSlots: Set<number>;
  writeSlots: Set<number>;
}

/**
 * What an instruction does, its nested buffers included. Memoize with the caller-provided cache: the scheduler asks
 * O(n²) times per block.
 */
export function effectsOf(instr: IrInstr, cache: Map<IrInstr, IrEffects> = new Map()): IrEffects {
  const hit = cache.get(instr);
  if (hit) return hit;
  const fx = ownEffectsOf(instr);
  forEachNestedBuffer(instr, (body) => {
    for (const sub of body) {
      const s = effectsOf(sub, cache);
      fx.reads = joinMemory(fx.reads, s.reads);
      fx.writes = joinMemory(fx.writes, s.writes);
      fx.control ||= s.control;
      fx.throws ||= s.throws;
      fx.creates ||= s.creates;
      fx.allSlots ||= s.allSlots;
      for (const x of s.readSlots) fx.readSlots.add(x);
      for (const x of s.writeSlots) fx.writeSlots.add(x);
    }
  });
  cache.set(instr, fx);
  return fx;
}

/**
 * What an instruction does itself, without what its nested buffers do.
 *
 * Classification groups:
 *  - pure: constants, arithmetic, fresh allocation, immutable string ops;
 *  - reads and writes of one kind of memory (`memory-kinds.ts`);
 *  - call-like, all memory: calls, extern ops, iterator protocol, await/async;
 *  - control: throw, jumps, await/async;
 *  - slot-precise: slot.read / slot.write by index; loop headers write their
 *    pre-allocated state slots; gen.* / raw.wasm touch unknown slots.
 *
 * A NEW instruction kind is a TS compile error here (`never` check) and a
 * runtime full barrier until classified — it can never silently become
 * re-orderable (#2134's founding requirement).
 */
export function ownEffectsOf(instr: IrInstr): IrEffects {
  const fx: IrEffects = {
    reads: NO_MEMORY,
    writes: NO_MEMORY,
    control: false,
    throws: false,
    creates: false,
    allSlots: false,
    readSlots: new Set(),
    writeSlots: new Set(stateSlotsOf(instr)),
  };
  switch (instr.kind) {
    // Pure: constants, arithmetic, allocation of fresh objects, immutable
    // string content ops. Re-ordering these is unobservable.
    case "const":
    case "buffer.value":
    case "string.const":
    case "binary":
    case "unary":
    case "select":
    case "box":
    case "unbox":
    case "tag.test":
    case "dyn.truthy": // #2949 S5.1 — ToBoolean read on the carrier: pure (no heap/control effect)
    case "dyn.undefined": // #7104 — the carrier's undefined constant: pure
    case "dyn.typeof":
    case "dyn.to_string":
    case "dyn.json_stringify":
    case "dyn.object_tag":
    case "dyn.string_carrier": // #7106 S1c — carrier recovery, no user code
    case "coerce.to_externref":
    case "coerce.from_externref":
    case "string.concat":
    case "string.eq":
    case "string.len":
    case "string.char_at":
    case "string.char_code_at":
      break;
    case "intrinsic":
      fx.throws = RUN_TIME_ABORT_INTRINSICS.has(instr.id);
      break;
    case "object.temporary": // (#9568) It never does, but only an instruction with an effect stays without a result.
    case "string.repeat": // a negative or an infinite count
      fx.throws = true;
      break;
    case "object.new":
    case "vec.new_fixed": // #1804 — fresh vec allocation, pure (like object.new)
    case "refcell.new":
    case "closure.new":
      fx.creates = true;
      break;
    case "extern.regex": // `RegExp_new` throws for a bad pattern
      fx.creates = fx.throws = true;
      break;
    case "global.get":
      fx.reads = memoryOf(globalMemory(instr.target));
      break;
    case "global.set":
      fx.writes = memoryOf(globalMemory(instr.target));
      break;
    case "object.get":
      fx.reads = memoryOf(fieldMemory(instr.name));
      break;
    case "object.set":
      fx.writes = memoryOf(fieldMemory(instr.name));
      break;
    case "class.get":
    case "fnctor.get":
      fx.reads = memoryOf(fieldMemory(instr.fieldName));
      break;
    case "class.set":
      fx.writes = memoryOf(fieldMemory(instr.fieldName));
      break;
    case "class.instanceof": // (#3144) reads the receiver's __tag struct field
      fx.reads = memoryOf(fieldMemory("__tag"));
      break;
    case "refcell.get":
      fx.reads = memoryOf("cell");
      break;
    case "refcell.set":
      fx.writes = memoryOf("cell");
      break;
    case "closure.cap":
      fx.reads = memoryOf("capture");
      break;
    case "vec.len":
      fx.reads = memoryOf("vector length");
      break;
    case "vec.set_length":
      fx.writes = memoryOf("vector length");
      break;
    case "vec.get":
      fx.reads = memoryOf("vector elements");
      break;
    case "vec.set":
      fx.writes = memoryOf("vector elements");
      break;
    case "buffer.get":
    case "buffer.matches":
      fx.reads = memoryOf(bufferMemory(instr.buffer));
      break;
    case "buffer.set":
    case "buffer.fill":
      fx.writes = memoryOf(bufferMemory(instr.buffer));
      break;
    case "buffer.copy":
      fx.reads = memoryOf(bufferMemory(instr.source));
      fx.writes = memoryOf(bufferMemory(instr.buffer));
      break;
    case "memory.load":
      fx.reads = addressedMemory(instr);
      break;
    case "memory.store":
      fx.writes = addressedMemory(instr);
      break;
    case "memory.bulk":
      fx.writes = addressedMemory();
      if (instr.operation === "copy") fx.reads = fx.writes;
      break;
    case "memory.grow":
      fx.reads = fx.writes = addressedMemory();
      break;
    // #6921 — loose `==` with an Object operand runs ToPrimitive (§7.2.14
    // steps 10-11): call-like. Strict `===` (§7.2.15) never enters user code,
    // so `loose: false` stays pure (#2949 S5.2).
    case "dyn.eq":
      if (instr.loose) fx.reads = fx.writes = "any";
      break;
    // Call-like: may read AND write arbitrary heap state. `extern.prop` can
    // trigger a host getter; iterator ops advance host iterator state.
    case "call": {
      const { effects } = instr;
      const operation = effects ? undefined : closedOperation(instr);
      if (effects) {
        fx.reads = memoryOf(...effects.reads);
        fx.writes = memoryOf(...effects.writes);
        fx.throws = effects.throws;
        fx.creates = effects.creates;
      } else if (operation) {
        fx.reads = operation.reads;
        fx.writes = operation.writes;
        fx.throws = operation.throws;
        fx.creates = operation.creates;
      } else fx.reads = fx.writes = "any";
      break;
    }
    case "class.call":
    case "class.super_init": // #3000-E — runs parent `_init` (writes parent fields on self)
    case "class.super_call": // #3000-E — static-dispatched parent method (arbitrary heap effect)
    case "class.static_call": // (#3144) — static method body, arbitrary heap effect
    case "closure.call":
    case "extern.call":
    case "class.new":
    case "fnctor.new":
    // #7106 S3a — runs an arbitrary user constructor body.
    case "dyn.construct":
    // #7106 S1e — reads and clears the __argc/__extras_argv protocol globals.
    case "dyn.arguments_length":
    // #7106 S3c — reads F.prototype (lazily materialised) and walks the chain.
    case "dyn.instanceof_fn":
    // #7106 — the generic runtime operator: reads `target.prototype` (an
    // accessor may run) and throws for a target it finds not callable.
    case "dyn.instanceof":
    // #7106 S1i — writes the __argc protocol global the callee prologue reads.
    case "dyn.publish_argc":
    // #7106 S1g — a Proxy receiver may run user traps, like member reads.
    case "dyn.own_property":
    case "extern.new":
    case "extern.prop":
    case "extern.propSet":
    // #3053 U1 — `__dyn_member_get` walks the proto chain and may fire a getter
    // (`__extern_get` runs accessors), so a dynamic member read is call-like:
    // it may read AND write arbitrary heap state. Conservative like extern.prop.
    case "dyn.member_get":
    // #3795 — strict dynamic [[Set]] may invoke accessors/proxy-like runtime
    // hooks and always mutates observable heap state.
    case "dyn.member_set":
    // #6921 — ToNumber on an Object runs ToPrimitive (§7.1.4 step 1), i.e.
    // user `valueOf` / `toString` / `@@toPrimitive`, and may throw (also
    // `+Symbol()`, `+1n`). Call-like until operand-tag refinement exists.
    case "dyn.to_number":
    case "iter.new":
    case "iter.next":
    case "iter.return":
      fx.reads = fx.writes = "any";
      break;
    // Reads of memory without a name, which run no user code: the receiver protocol global (#7106 S3c), the realm's
    // global object (#7106), the result record of an iterator step.
    case "dyn.current_this":
    case "dyn.global_object":
    case "iter.done":
    case "iter.value":
      fx.reads = "any";
      break;
    // Control that touches no memory: never re-ordered with an access to memory, never dropped.
    case "throw":
    case "br.label":
    case "early.return":
      fx.control = true;
      break;
    // A suspension, or the completion of an async function: other code runs.
    case "await":
    case "gen.start":
    case "gen.yield":
    case "async.return":
    case "async.throw":
      fx.reads = fx.writes = "any";
      fx.control = true;
      break;
    // Generator ops read/write the function-level buffer/pendingThrow slots
    // (slot indices live on IrFunction, not on the instr) plus the heap.
    // Raw embedded Wasm may contain arbitrary ops including local.set.
    case "gen.push":
    case "gen.epilogue":
    case "gen.yieldStar":
    case "gen.setReturn":
    case "raw.wasm":
      fx.reads = fx.writes = "any";
      fx.allSlots = true;
      break;
    case "slot.read":
      fx.readSlots.add(instr.slotIndex);
      break;
    case "slot.write":
      fx.writeSlots.add(instr.slotIndex);
      break;
    // A loop gives its parameters their values, so none can leave it or stand for another one of the same type.
    case "loop.param":
      fx.control = true;
      break;
    case "forof.vec":
      fx.reads = memoryOf("vector length", "vector elements");
      break;
    case "forof.iter": // iterator protocol host calls
      fx.reads = fx.writes = "any";
      break;
    case "forof.string":
      fx.reads = "any";
      break;
    // These do nothing but run their buffers and write their state slots.
    case "while.loop":
    case "for.loop":
    case "try":
    case "if":
    case "if.stmt":
    case "labeled.block":
    case "switch":
      break;
    default: {
      // Future instruction kinds default to a full barrier so a new kind can
      // never silently become re-orderable.
      const _exhaustive: never = instr;
      void _exhaustive;
      fx.reads = fx.writes = "any";
      fx.control = true;
      fx.allSlots = true;
      break;
    }
  }
  return fx;
}

/** Whether it stores into memory, or runs code that could: user code, a getter, a `valueOf`, a call nothing describes. */
export function writesMemory(fx: IrEffects): boolean {
  return touchesMemory(fx.writes);
}

/** No observable effects at all — freely re-orderable and droppable. */
export function effectsArePure(fx: IrEffects): boolean {
  return !fx.throws && touchesNothing(fx);
}

/** Neither memory, slots nor control. It may still throw, or end the program. */
export function touchesNothing(fx: IrEffects): boolean {
  return (
    !touchesMemory(fx.reads) &&
    !writesMemory(fx) &&
    !fx.control &&
    !fx.allSlots &&
    fx.readSlots.size === 0 &&
    fx.writeSlots.size === 0
  );
}

/** Whether it must stay on its side of a jump, a suspension or a `throw`. */
function isOrderedWithControl(fx: IrEffects): boolean {
  return fx.control || fx.throws || writesMemory(fx) || touchesMemory(fx.reads);
}

/** Whether it writes to memory or to a slot. */
function writesSomething(fx: IrEffects): boolean {
  return writesMemory(fx) || fx.allSlots || fx.writeSlots.size > 0;
}

/** Whether it must stay on its side of an instruction that may throw: a catch sees what was written before. */
function isOrderedWithThrows(fx: IrEffects): boolean {
  return fx.throws || writesSomething(fx);
}

/** Whether it changes nothing that another instruction could see, now or after a `throw`. It may read. */
export function effectsOnlyRead(fx: IrEffects): boolean {
  return !fx.control && !isOrderedWithThrows(fx);
}

/** May re-ordering `a` across `b` change observable behavior? */
export function effectsConflict(a: IrEffects, b: IrEffects): boolean {
  if (memoryOverlaps(a.writes, joinMemory(b.reads, b.writes)) || memoryOverlaps(b.writes, a.reads)) return true;
  if ((a.control && isOrderedWithControl(b)) || (b.control && isOrderedWithControl(a))) return true;
  if ((a.throws && isOrderedWithThrows(b)) || (b.throws && isOrderedWithThrows(a))) return true;
  const aTouchesSlots = a.allSlots || a.readSlots.size > 0 || a.writeSlots.size > 0;
  const bTouchesSlots = b.allSlots || b.readSlots.size > 0 || b.writeSlots.size > 0;
  if (a.allSlots && bTouchesSlots) return true;
  if (b.allSlots && aTouchesSlots) return true;
  for (const s of a.writeSlots) {
    if (b.readSlots.has(s) || b.writeSlots.has(s)) return true;
  }
  for (const s of b.writeSlots) {
    if (a.readSlots.has(s)) return true;
  }
  return false;
}

/**
 * The `if` in `before` that gives `value`, where it can run behind all that follows it there. The last one runs in the same
 * place, whatever it does. Another one must only read: it would not run any more where what follows it jumps.
 */
export function movableBranch(
  value: IrValueId,
  before: readonly IrInstr[],
  cache: Map<IrInstr, IrEffects>,
): IrInstrIf | undefined {
  let position = before.length - 1;
  while (position >= 0 && before[position]!.result !== value) position--;
  const branch = before[position];
  if (branch?.kind !== "if") return undefined;
  if (position === before.length - 1) return branch;
  const effects = effectsOf(branch, cache);
  if (effects.control || writesSomething(effects)) return undefined;
  for (let behind = position + 1; behind < before.length; behind++) {
    if (effectsConflict(effects, effectsOf(before[behind]!, cache))) return undefined;
  }
  return branch;
}

/**
 * May an operand with these effects be evaluated in the middle of `consumer`? An access to an element takes the data of its
 * vector first, and a push in the index or the value may give the vector new data.
 */
export function canRunInside(operand: IrEffects, consumer: IrInstr): boolean {
  return !writesMemory(operand) || (consumer.kind !== "vec.get" && consumer.kind !== "vec.set");
}

// ── #2134 slice 2 — emission-schedule verification ──────────────────────────

/** One program-order violation found in a computed emission schedule. */
export interface EmissionScheduleViolation {
  /** Program-order index of the instruction that was moved. */
  readonly defIndex: number;
  /** Program-order index of the conflicting instruction it crossed. */
  readonly pastIndex: number;
  readonly reason: string;
}

/**
 * Independent post-hoc check of the scheduler's output (#2134 acceptance
 * criterion 2). The anchor pass in `lower.ts` DECIDES which single-use defs
 * may defer to their use site; this function RE-DERIVES legality from first
 * principles — pairwise over the emitted effectful instructions, not a re-run
 * of the anchor loop — so a bug in the pass cannot hide itself:
 *
 *   For every pair `i < k` (program order) of emitted instructions whose
 *   effects conflict, `i` must execute no later than `k`. Execution point is
 *   `emissionIdx[]`; an equal index means both execute within one lazy tree,
 *   which is legal only when `k`'s tree transitively consumes `i`'s result
 *   (operands execute before their consumer, unless `canRunInside` says that
 *   it reads before them; `i` can never consume `k` — SSA def-before-use).
 *
 * `emissionIdx[i] === Infinity` marks a never-emitted instruction (dead pure
 * value, or a read consumed only by dead chains) — it executes nowhere and
 * constrains nothing. `usesOf` is injected by the caller so this leaf module
 * mirrors the scheduler's exact operand-surface semantics (`collectIrUses`)
 * without importing `lower.ts`.
 */
export function verifyEmissionSchedule(
  instrs: readonly IrInstr[],
  emissionIdx: readonly number[],
  isLazyAt: readonly boolean[],
  usesOf: (instr: IrInstr) => readonly IrValueId[],
  cache: Map<IrInstr, IrEffects> = new Map(),
): EmissionScheduleViolation[] {
  const out: EmissionScheduleViolation[] = [];
  const n = instrs.length;

  // Only emitted, non-pure instructions participate — a pure effect summary
  // conflicts with nothing (`effectsConflict` is false against it).
  const effectful: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(emissionIdx[i])) continue; // never emitted
    if (!effectsArePure(effectsOf(instrs[i], cache))) effectful.push(i);
  }
  if (effectful.length < 2) return out;

  const defIdxOf = new Map<IrValueId, number>();
  instrs.forEach((instr, i) => {
    if (instr.result !== null) defIdxOf.set(instr.result, i);
  });
  /** Does the lazy tree rooted at `k` transitively consume `target`? */
  const treeConsumes = (k: number, target: IrValueId): boolean => {
    const seen = new Set<number>();
    const stack = [k];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const u of usesOf(instrs[cur])) {
        if (u === target) return true;
        const d = defIdxOf.get(u);
        if (d !== undefined && isLazyAt[d]) stack.push(d);
      }
    }
    return false;
  };

  // (#8962) The earliest execution from each effectful instruction on: past the last one that executes no later than
  // `i`, every pair keeps program order.
  const earliest = effectful.map((i) => emissionIdx[i]!);
  for (let b = earliest.length - 2; b >= 0; b--) earliest[b] = Math.min(earliest[b]!, earliest[b + 1]!);

  for (let a = 0; a < effectful.length; a++) {
    const i = effectful[a]!;
    const ei = emissionIdx[i]!;
    for (let b = a + 1; b < effectful.length && earliest[b]! <= ei; b++) {
      const k = effectful[b]!;
      const ek = emissionIdx[k]!;
      if (ei < ek) continue; // program order preserved
      const fi = effectsOf(instrs[i]!, cache);
      if (!effectsConflict(fi, effectsOf(instrs[k]!, cache))) continue;
      if (ei === ek) {
        const r = instrs[i]!.result;
        if (r !== null && treeConsumes(k, r) && canRunInside(fi, instrs[k]!)) continue; // operand-before-consumer
        out.push({
          defIndex: i,
          pastIndex: k,
          reason:
            `conflicting ${instrs[i]!.kind}@${i} and ${instrs[k]!.kind}@${k} emitted in the same ` +
            `tree (idx ${ei}) out of program order`,
        });
        continue;
      }
      out.push({
        defIndex: i,
        pastIndex: k,
        reason: `deferred ${instrs[i]!.kind}@${i} (emits at ${ei}) crosses conflicting ${instrs[k]!.kind}@${k} (emits at ${ek})`,
      });
    }
  }
  return out;
}

/**
 * Whether an instruction runs even if nothing reads its result, and so keeps its operands. Its effects say so
 * (`effectsOf`, the nested buffers included); a read may go, also one that would trap. A statement that runs nested
 * buffers stays whatever they hold.
 */
export function isSideEffecting(i: IrInstr, cache: Map<IrInstr, IrEffects> = new Map()): boolean {
  return changesAnything(effectsOf(i, cache)) || (i.result === null && hasNestedBuffers(i));
}

/** Whether effects are more than an answer that code may do without. */
export const changesAnything = (fx: IrEffects): boolean =>
  writesMemory(fx) || fx.control || fx.throws || fx.allSlots || fx.writeSlots.size > 0;

/**
 * The slots an instruction keeps its own state in and writes without a
 * `slot.write`: loop cursors, the caught value, a switch discriminant,
 * (#8139) how a `yield*` was resumed.
 */
export function stateSlotsOf(instr: IrInstr): readonly number[] {
  switch (instr.kind) {
    case "forof.vec":
      return [instr.counterSlot, instr.lengthSlot, instr.vecSlot, instr.dataSlot, instr.elementSlot];
    case "forof.iter":
      return [instr.iterSlot, instr.resultSlot, instr.elementSlot];
    case "forof.string":
      return [instr.counterSlot, instr.lengthSlot, instr.strSlot, instr.elementSlot];
    case "try":
      return instr.catchClause && instr.catchClause.payloadSlot >= 0 ? [instr.catchClause.payloadSlot] : [];
    case "switch":
      return [instr.discSlot];
    case "gen.yield":
      return instr.delegation ? [instr.delegation.receivedSlot, instr.delegation.modeSlot] : [];
    default:
      return [];
  }
}
