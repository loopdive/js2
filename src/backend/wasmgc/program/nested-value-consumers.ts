// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { globalGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { someInstruction, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { oneBlockDeeper } from "../../../wasm/model/branch-targets.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { asciiTokenRegionOperand as operand } from "../../../shared/contracts/ascii-token-region.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { descriptorUse, ordinaryOwnerBefore } from "./own-layout-read.js";
import type { NestedReceiverPlan } from "./nested-receiver-fields.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const reads = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;
const exits = (op: NeutralInstr | undefined, depth: number) => op?.op === "br_if" && op.depth === depth;

// The original use already contains a signed i31 arm. It stays at the
// same label depth and no operation runs between publication check and
// reading the word. Keep the saved JS value for any subsequent uses.
export function integerConsumer(ops: NeutralInstr[], at: number, word: number) {
  const [save, load, test, use] = ops.slice(at, at + 4);
  if (
    save?.op !== "local.set" ||
    !reads(load, save.index) ||
    test?.op !== "object.is" ||
    test.type !== SMALL_INTEGER ||
    test.nullable ||
    use?.op !== "if" ||
    !use.else ||
    use.then.length > 5 ||
    use.then.some((o) => "body" in o || "then" in o) ||
    use.blockType.kind !== "val"
  )
    return;
  const [input, cast, unbox] = use.then;
  if (
    !reads(input, save.index) ||
    cast?.op !== "object.as" ||
    cast.type !== SMALL_INTEGER ||
    cast.nullable ||
    unbox?.op !== "integer.unbox"
  )
    return;
  const end = at + 4;
  const hit: NeutralInstr[] = [globalGet(word), { op: "integer.box" }, save, globalGet(word), ...use.then.slice(3)];
  return { end, blockType: use.blockType, hit, miss: oneBlockDeeper(ops.slice(at, end)) };
}

type Probe = { at: number; payload: number; save: Extract<NeutralInstr, { op: "local.set" }> };
export type CursorRoot = { end: number; key: number; use: { save: { index: number } } };

/** A checked root descriptor must feed this exact ordinary owner test.
 * Only two scratch assignments disappear. The first payload overwrites
 * raw, and the second probe will consume the saved cell instead of base. */
export function cursorOwnerPrefix(
  ops: NeutralInstr[],
  s: Pick<NativeReceiverSlots, "object" | "propEntry">,
  root: CursorRoot,
  first: Probe,
  last: Probe,
  base: number,
) {
  if (root.end + 11 !== first.at) return false;
  const prefix = ordinaryOwnerBefore(ops, first.at, s.object, base);
  if (!prefix || prefix.raw.index === base || prefix.miss.depth !== 0 || prefix.reject.depth !== 0) return false;
  const overwrite = ops[first.payload + 2];
  if (
    !readsPayload(ops, root.end, s.propEntry, root.use.save.index) ||
    overwrite?.op !== "local.set" ||
    overwrite.index !== prefix.raw.index
  )
    return false;
  let privateOwner = true;
  walkInstructionDag([...ops.slice(first.payload, last.at), ...ops.slice(last.payload)], (op) => {
    if (op.op === "local.get" && op.index === base) privateOwner = false;
  });
  return privateOwner;
}

// The registered native dispatch returns -1 on either descriptor miss.
// Check the original prefix, including all arms of the truth tests. In
// particular never hoist a miss above a write or a call that can invoke JS.
const dispatchPrefix = new Set([
  "local.get",
  "local.set",
  "local.tee",
  "global.get",
  "record.get",
  "integer.unbox",
  "i32.const",
  "i32.and",
  "i32.eqz",
  "i32.ne",
  "i32.ge_u",
  "i32.gt_u",
  "i32.lt_s",
  "object.is",
  "object.as",
  "object.is_null",
  "object.non_null",
  "object.same",
  "value.from_object",
  "value.to_object",
  "br_if",
  "br",
  "if",
  "block",
]);

type Match = ReturnType<typeof directCallMatcher>;

function readsPayload(ops: NeutralInstr[], at: number, entry: number, cell: number) {
  const value = ops[at + 1];
  return (
    reads(ops[at], cell) && value?.op === "record.get" && value.type === entry && value.field === PROP_ENTRY_FIELD.value
  );
}

function dataCell(ops: NeutralInstr[], at: number, entry: number) {
  const use = descriptorUse(ops, at + 4, entry);
  if (!use || use.slow.some((o) => o.op === "br_if" && o.depth !== 1)) return;
  const mask = use.check[1],
    bits = use.check[3];
  if (
    mask?.op !== "i32.const" ||
    mask.value !== (flags.accessor | flags.tombstone) ||
    bits?.op !== "i32.const" ||
    bits.value !== 0
  )
    return;
  const payload = at + 4 + use.slow.length;
  if (!readsPayload(ops, payload, entry, use.save.index)) return;
  return { at, payload, save: use.save };
}

export function cursorProbes(
  ops: NeutralInstr[],
  s: NativeReceiverSlots,
  match: Match,
  keys: ReadonlyMap<number, number>,
  plan: Pick<NestedReceiverPlan, "root" | "fields">,
  receiver: number,
) {
  const fields = ["locations", "version"] as const;
  const probes: (Probe & { key: number; slot: number })[] = [];
  if (keys.get(operand("options")) !== plan.root) return;
  let owner: number | undefined;
  for (let at = 0; at < ops.length && probes.length < fields.length; at++) {
    const base = ops[at],
      arg = ops[at + 2];
    if (
      base?.op !== "local.get" ||
      base.index === receiver ||
      ops[at + 1]?.op !== "object.non_null" ||
      arg?.op !== "local.get" ||
      arg.index !== operand(fields[probes.length]!) ||
      !match(ops[at + 3], s.findOwn)
    )
      continue;
    const key = keys.get(arg.index);
    const slot = key === undefined ? undefined : plan.fields.get(key);
    const use = dataCell(ops, at, s.propEntry);
    if (key === undefined || slot === undefined || !use || (owner !== undefined && owner !== base.index)) return;
    owner = base.index;
    probes.push({ ...use, slot, key });
  }
  if (probes.length !== 2 || owner === undefined) return;
  const first = probes[0]!,
    last = probes[1]!,
    base = owner;
  let safe = true;
  walkInstructionDag(ops.slice(0, last.at), (o) => {
    if (o.op === "call") {
      if (!match(o, s.findOwn) && (s.fieldTest === undefined || !match(o, s.fieldTest.truth))) safe = false;
    } else if (!dispatchPrefix.has(o.op)) safe = false;
  });
  walkInstructionDag(ops.slice(first.at, last.at), (o) => {
    if ((o.op === "local.tee" || o.op === "local.set") && o.index === base) safe = false;
  });
  if (!safe) return;

  // Binding the two cells together can reject the second cell early.
  // Even the descriptor-only path must prove there is no intervening
  // exit other than the same miss, nor a potentially trapping read.
  const after = first.payload + 2;
  if (ops[after]?.op !== "local.set") return;
  if (after + 1 === last.at) return { probes, first, last, base, uses: undefined };
  const field = s.fieldTest;
  if (field?.falseGlobal === undefined || first.save.index !== last.save.index) return;
  const raw = falsy(ops, after, field, match),
    firstEnd = after + 2;
  if (raw === undefined || !contextRead(ops, firstEnd, last.at, s, match, raw, first.save.index)) return;
  const uses = integerUse(ops, raw, firstEnd, last);
  return { probes, first, last, base, uses };
}

// These are root-block sites. Reject any use, including one in a
// nested arm, before a dominating overwrite of the skipped scratch.
function overwritten(ops: NeutralInstr[], from: number, local: number) {
  for (let i = from; i < from + 24; i++) {
    const op = ops[i];
    if (!op) return false;
    if ((op.op === "local.set" || op.op === "local.tee") && op.index === local) return true;
    if (someInstruction([op], (use) => reads(use, local))) return false;
  }
  return false;
}

// A successful check exits this block. Only the original falsy
// predicate and the exact same miss continuation are admissible.
function falsy(ops: NeutralInstr[], at: number, field: NonNullable<NativeReceiverSlots["fieldTest"]>, match: Match) {
  const raw = ops[at],
    check = ops[at + 1];
  if (raw?.op !== "local.set" || check?.op !== "block" || check.blockType.kind !== "empty") return;
  const [value, test, same, fallback, truth, miss] = check.body;
  if (
    check.body.length !== 6 ||
    !reads(value, raw.index) ||
    test?.op !== "object.is" ||
    test.type !== COMPARABLE_OBJECT ||
    !test.nullable ||
    same?.op !== "if" ||
    same.blockType.kind !== "empty" ||
    same.else ||
    same.then.length !== 10 ||
    !reads(fallback, raw.index) ||
    !match(truth, field.truth) ||
    !exits(miss, 1)
  )
    return;
  for (const i of [0, 5]) {
    const [load, cast, other, equal, done] = same.then.slice(i);
    if (
      !reads(load, raw.index) ||
      cast?.op !== "object.as" ||
      cast.type !== COMPARABLE_OBJECT ||
      !cast.nullable ||
      other?.op !== "global.get" ||
      (i === 0 && other.index !== field.falseGlobal) ||
      equal?.op !== "object.same" ||
      !exits(done, 1)
    )
      return;
  }

  return raw.index;
}

// The integer test can move before the context read only if every
// intervening exit resumes the same general path. Match that whole read,
// including its owner check and both arms of the truth test.
function contextRead(
  ops: NeutralInstr[],
  start: number,
  end: number,
  slots: NativeReceiverSlots,
  match: Match,
  raw: number,
  cell: number,
) {
  const at = start + 10;
  if (!reads(ops[start], operand("context"))) return false;
  const owner = ordinaryOwnerBefore(ops, at, slots.object);
  if (!owner || owner.raw.index !== raw || owner.miss.depth || owner.reject.depth) return false;
  if (
    !reads(ops[at], owner.save.index) ||
    ops[at + 1]?.op !== "object.non_null" ||
    !reads(ops[at + 2], operand("override")) ||
    !match(ops[at + 3], slots.findOwn)
  )
    return false;
  const probe = dataCell(ops, at, slots.propEntry);
  return (
    probe?.save.index === cell &&
    probe.payload + 4 === end &&
    falsy(ops, probe.payload + 2, slots.fieldTest!, match) === raw
  );
}

function integerUse(ops: NeutralInstr[], raw: number, firstEnd: number, last: Probe) {
  const lastEnd = last.payload + 5;
  const [integer, inverse, reject] = ops.slice(last.payload + 2, lastEnd);
  if (
    integer?.op !== "object.is" ||
    integer.type !== SMALL_INTEGER ||
    integer.nullable ||
    inverse?.op !== "i32.eqz" ||
    !exits(reject, 0)
  )
    return;
  if (
    !overwritten(ops, firstEnd, raw) ||
    !overwritten(ops, firstEnd, last.save.index) ||
    !overwritten(ops, lastEnd, last.save.index)
  )
    return;
  return { firstEnd, lastEnd };
}
