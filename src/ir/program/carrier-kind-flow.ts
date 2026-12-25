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
/** What a call answers, given the kinds of its operands; `undefined`: anything. */
export type CallAnswer = (call: Call, kindsOf: (value: IrValueId) => Kinds) => Kinds | undefined;

/** The front end's helpers over two carriers that can take a number as it is: `+` and the relational operators. */
const TAKES_NUMBERS: ReadonlySet<string | undefined> = new Set([
  IR_DYN_ADD_FN,
  ...Object.values(RELATIONAL_OPERATORS).map((operator) => operator.helper),
]);

/** The front end's helper `instr` calls, if it calls one. */
const helperOf = (instr: IrInstr): string | undefined =>
  instr.kind === "call" && instr.target.binding.kind === "runtime" ? instr.target.binding.symbol : undefined;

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

  const values = new Map<IrValueId, Kinds>();
  /** The carrier slots that only `slot.read` and `slot.write` touch. */
  const slots = new Map<number, Kinds>();
  for (const { index, type } of fn.slots ?? []) if (type.kind === "externref") slots.set(index, []);
  for (const instr of instrs) for (const slot of stateSlotsOf(instr)) slots.delete(slot);

  const kindsOf = (value: IrValueId): Kinds =>
    values.get(value) ?? (definitions.has(value) ? [] : known.kindsOf(value));
  const either = (a: Kinds, b: Kinds): Kinds => admitted.filter((kind) => a.includes(kind) || b.includes(kind));
  const sumOf = (a: Kinds, b: Kinds): Kinds => {
    if (a.length === 0 || b.length === 0) return [];
    const isAll = (kinds: Kinds, role: "concat" | "numeric") => kinds.every((kind) => ADD_ROLE[kind] === role);
    if (isAll(a, "concat") || isAll(b, "concat")) return ["string"];
    return isAll(a, "numeric") && isAll(b, "numeric") ? ["number"] : admitted;
  };
  /** What the stores that reach a read as `def` left in the slot. */
  const reachingKinds = (def: SlotDef): Kinds => {
    const seen = new Set<SlotDef>([def]);
    let all: Kinds = [];
    for (const each of seen) {
      if (each.kind === "merge") for (const input of each.inputs) seen.add(input);
      else if (each.kind === "guarded") seen.add(each.def);
      else if (each.kind === "write") all = either(all, kindsOf(each.write.value));
      else return admitted;
    }
    return all;
  };
  const answered = (instr: IrInstr): Kinds | undefined => {
    switch (instr.kind) {
      case "slot.read":
        return slots.has(instr.slotIndex) ? reachingKinds(reaching.get(instr.result!)!) : undefined;
      case "coerce.to_externref":
        return kindsOf(instr.value);
      case "if":
        return either(kindsOf(instr.thenValue), kindsOf(instr.elseValue));
      case "dyn.member_get": {
        const receiver = kindsOf(instr.recv);
        if (constantKeyOf(definitions, instr.key) !== "length" || receiver.some((kind) => kind !== "string"))
          return undefined;
        return receiver.length === 0 ? [] : ["number"];
      }
      case "call":
        return helperOf(instr) === IR_DYN_ADD_FN
          ? sumOf(kindsOf(instr.args[0]!), kindsOf(instr.args[1]!))
          : answerOf(instr, kindsOf);
      default:
        return undefined;
    }
  };
  /** `more` added to what `at` holds; whether that is new. */
  const add = <K>(held: Map<K, Kinds>, at: K, more: Kinds): boolean => {
    const before = held.get(at) ?? [];
    const after = either(before, more);
    held.set(at, after);
    return after.length > before.length;
  };
  let grows = true;
  while (grows) {
    grows = false;
    for (const instr of instrs) {
      if (instr.kind === "slot.write" && slots.has(instr.slotIndex))
        grows = add(slots, instr.slotIndex, kindsOf(instr.value)) || grows;
      if (instr.result !== null)
        grows = add(values, instr.result, answered(instr) ?? known.kindsOf(instr.result)) || grows;
    }
  }
  for (const [value, kinds] of values)
    if (kinds.length > 0 && kinds.length < known.kindsOf(value).length) known.learn(value, kinds);

  const numbers = new Set(
    [...slots].filter(([, kinds]) => kinds.length === 1 && kinds[0] === "number").map(([at]) => at),
  );
  const reads = new Map<IrValueId, number>();
  for (const instr of instrs) if (instr.kind === "slot.read") reads.set(instr.result!, instr.slotIndex);
  const takesNumber = (instr: IrInstr): boolean => {
    if (instr.kind === "slot.write") return numbers.has(instr.slotIndex);
    if (instr.kind === "unbox") return instr.tagId === JS_TAG_IDS.NumberF64;
    return instr.kind === "dyn.to_number" || TAKES_NUMBERS.has(helperOf(instr));
  };
  // A slot that goes makes its writes a use that takes no number.
  const isRefused = (instr: IrInstr): boolean =>
    !takesNumber(instr) && directUses(instr).some((value) => numbers.delete(reads.get(value) ?? -1));
  while (instrs.some(isRefused));
  return numbers;
}
