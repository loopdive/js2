// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8624, #9367) The kinds a function's dynamic values and locals can hold. `s.charCodeAt(i)` answers a number, so the
 * sums it enters and the local that collects them hold numbers too; a sum with a string is a string. The flow starts
 * from none and only adds, so a local whose store reads it (`text += x`) is judged by its other stores. A read of a
 * local holds what the stores that reach it left there. What the flow does not model may hold any kind.
 */
import { IR_DYN_ADD_FN, RELATIONAL_OPERATORS } from "../../shared/contracts/dynamic-operator-helpers.js";
import { stateSlotsOf } from "../analysis/effects.js";
import { slotSsaOf, type SlotDef } from "../analysis/slot-ssa.js";
import { directUses, forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import type { Call } from "./builtin-method-algorithms.js";
import { constantKeyOf } from "./dynamic-member-access.js";
import type { KnownKinds } from "./dynamic-value-chains.js";
import { ADD_ROLE, type CarrierKind } from "./dynamic-value-kinds.js";

type Kinds = readonly CarrierKind[];
/** What the flow finds kinds for: a value, or a definition of a slot. */
type FlowNode = IrValueId | SlotDef;
/** What a call answers, given the kinds of its operands; `undefined`: anything. */
export type CallAnswer = (call: Call, kindsOf: (value: IrValueId) => Kinds) => Kinds | undefined;

/** The front end's helpers over two carriers that can take a number as it is: `+` and the relational operators. */
const TAKES_NUMBERS: ReadonlySet<string | undefined> = new Set([
  IR_DYN_ADD_FN,
  ...Object.values(RELATIONAL_OPERATORS).map((operator) => operator.helper),
]);

const isNumber = (kinds: Kinds): boolean => kinds.length === 1 && kinds[0] === "number";

/** The front end's helper `instr` calls, if it calls one. */
const helperOf = (instr: IrInstr): string | undefined =>
  instr.kind === "call" && instr.target.binding.kind === "runtime" ? instr.target.binding.symbol : undefined;

/** The kinds of `a + b`; `undefined`: any that is admitted. */
function sumOf(a: Kinds, b: Kinds): Kinds | undefined {
  if (a.length === 0 || b.length === 0) return [];
  const isAll = (kinds: Kinds, role: "concat" | "numeric") => kinds.every((kind) => ADD_ROLE[kind] === role);
  if (isAll(a, "concat") || isAll(b, "concat")) return ["string"];
  const mayBeBigInt = a.includes("bigint") || b.includes("bigint");
  return isAll(a, "numeric") && isAll(b, "numeric") && !mayBeBigInt ? ["number"] : undefined;
}

/** Those of `slots` that are written nothing but numbers and whose readers all take one. */
function numberSlotsOf(
  instrs: readonly IrInstr[],
  slots: ReadonlySet<number>,
  kindsOf: (value: IrValueId) => Kinds,
): ReadonlySet<number> {
  const numbers = new Set<number>();
  const reads = new Map<IrValueId, number>();
  for (const instr of instrs) {
    if (instr.kind === "slot.write" && slots.has(instr.slotIndex)) numbers.add(instr.slotIndex);
    if (instr.kind === "slot.read") reads.set(instr.result!, instr.slotIndex);
  }
  for (const instr of instrs)
    if (instr.kind === "slot.write" && !isNumber(kindsOf(instr.value))) numbers.delete(instr.slotIndex);
  const takesNumber = (instr: IrInstr): boolean => {
    if (instr.kind === "slot.write") return numbers.has(instr.slotIndex);
    if (instr.kind === "unbox") return instr.tagId === JS_TAG_IDS.NumberF64;
    return instr.kind === "dyn.to_number" || TAKES_NUMBERS.has(helperOf(instr));
  };
  // A slot that goes makes its writes a use that takes no number.
  for (let before = -1; numbers.size > 0 && numbers.size !== before; ) {
    before = numbers.size;
    for (const instr of instrs)
      if (!takesNumber(instr)) for (const value of directUses(instr)) numbers.delete(reads.get(value) ?? -1);
  }
  return numbers;
}

/**
 * Records in `known` the kinds the flow finds. Answers the slots that hold nothing but numbers and
 * whose readers all take one, so that they need no carrier.
 */
export function carrierKindFlow(
  fn: IrFunction,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  known: KnownKinds,
  admitted: Kinds,
  answerOf: CallAnswer,
): ReadonlySet<number> {
  const instrs: IrInstr[] = [];
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, (i) => void instrs.push(i));
  const reaching = slotSsaOf(fn)?.reaching;
  if (!reaching) return new Set();

  /** The carrier slots that only `slot.read` and `slot.write` touch. */
  const slots = new Set<number>();
  for (const { index, type } of fn.slots ?? []) if (type.kind === "externref") slots.add(index);
  for (const instr of instrs) for (const slot of stateSlotsOf(instr)) slots.delete(slot);

  const found = new Map<FlowNode, Kinds>();
  const readers = new Map<FlowNode, Set<FlowNode>>();
  const pending = new Set<FlowNode>();
  let reader: FlowNode;
  /** What `node` holds so far; whoever reads it is judged again when that grows. */
  const kindsAt = (node: FlowNode): Kinds => {
    if (typeof node === "number" && !definitions.has(node)) return known.kindsOf(node);
    const at = readers.get(node);
    if (at) at.add(reader);
    else {
      readers.set(node, new Set([reader]));
      if (typeof node !== "number") pending.add(node);
    }
    return found.get(node) ?? [];
  };
  const either = (a: Kinds, b: Kinds): Kinds => admitted.filter((kind) => a.includes(kind) || b.includes(kind));
  /** What the stores that reach a read as `def` left in the slot. */
  const reachingKinds = (def: SlotDef): Kinds => {
    if (def.kind === "write") return kindsAt(def.write.value);
    if (def.kind === "guarded") return kindsAt(def.def);
    return def.kind === "merge" ? def.inputs.map(kindsAt).reduce(either, []) : admitted;
  };
  const answered = (instr: IrInstr): Kinds | undefined => {
    switch (instr.kind) {
      case "slot.read":
        return slots.has(instr.slotIndex) ? kindsAt(reaching.get(instr.result!)!) : undefined;
      case "coerce.to_externref":
        return kindsAt(instr.value);
      case "if":
        return either(kindsAt(instr.thenValue), kindsAt(instr.elseValue));
      case "dyn.member_get": {
        const receiver = kindsAt(instr.recv);
        if (constantKeyOf(definitions, instr.key) !== "length" || receiver.some((kind) => kind !== "string"))
          return undefined;
        return receiver.length === 0 ? [] : ["number"];
      }
      case "call":
        return helperOf(instr) === IR_DYN_ADD_FN
          ? (sumOf(kindsAt(instr.args[0]!), kindsAt(instr.args[1]!)) ?? admitted)
          : answerOf(instr, kindsAt);
      default:
        return undefined;
    }
  };
  const results = new Map<FlowNode, IrInstr>();
  for (const instr of instrs) if (instr.result !== null) results.set(instr.result, instr);
  for (const value of results.keys()) pending.add(value);
  for (const node of pending) {
    pending.delete(node);
    reader = node;
    const before = found.get(node) ?? [];
    const held = typeof node === "number" ? (answered(results.get(node)!) ?? known.kindsOf(node)) : reachingKinds(node);
    const after = either(before, held);
    if (after.length === before.length) continue;
    found.set(node, after);
    for (const each of readers.get(node) ?? []) pending.add(each);
  }
  for (const value of results.keys() as Iterable<IrValueId>) {
    const kinds = found.get(value) ?? [];
    if (kinds.length > 0 && kinds.length < known.kindsOf(value).length) known.learn(value, kinds);
  }

  return numberSlotsOf(instrs, slots, (value) => found.get(value) ?? known.kindsOf(value));
}
