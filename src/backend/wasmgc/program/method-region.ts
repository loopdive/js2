// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import type { HelperSites } from "./receiver-helper-sites.js";
import type { HelperLookup } from "./receiver-helper-lookup.js";
import { inheritedPair, resolveInheritedPair } from "./inherited-layout-pair.js";
import { descriptorUse } from "./own-layout-read.js";
import type { cursorMethodTags } from "./cursor-method-tags.js";
import { field } from "./compact-record-storage.js";
import { outline } from "./outlined-method-region.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { ValType } from "../../../wasm/model/instructions.js";
const empty = { kind: "empty" } as const;
const miss: Instr = { op: "br_if", depth: 0 };
const eqz: Instr = { op: "i32.eqz" };
type Tags = NonNullable<ReturnType<typeof cursorMethodTags>>;
function match(ops: Instr[], i: number, sites: HelperSites, slots: NativeReceiverSlots, tags: Tags, fn: number) {
  const pair = inheritedPair(ops, i, sites, slots.object);
  if (!pair?.own.proven || !pair.inherited.proven) return;
  const use = descriptorUse([{ op: "local.set", index: pair.cell }, ...ops.slice(i + 7, i + 17)], 0, slots.propEntry);
  const base = ops[i + 17],
    read = ops[i + 18];
  if (
    !use ||
    base?.op !== "local.get" ||
    base.index !== pair.cell ||
    read?.op !== "struct.get" ||
    read.typeIdx !== slots.propEntry ||
    read.fieldIdx !== PROP_ENTRY_FIELD.value
  )
    return;
  const proof = tags(fn, ops, i + 19);
  if (!proof?.closed || proof.consumed !== 18) return;
  const raw = proof.value;
  if ([pair.owner, pair.parent, pair.cell, pair.key].includes(raw)) return;
  return { pair, use, base, read, proof, raw };
}
export function methodGroup(
  ops: Instr[],
  start: number,
  sites: HelperSites,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  tags: Tags,
  fn: number,
  ready: number,
  view: number,
  temp: number,
  mod: PhysicalModuleStorage,
  locals: readonly { type: ValType }[],
  rewrite: (ops: Instr[]) => Instr[],
  dispatch?: { owner: number; parent: number; checked: number },
) {
  const first = match(ops, start, sites, slots, tags, fn);
  if (!first) return;
  const { owner, parent, cell } = first.pair;
  const rows = [first];
  for (let i = start + 37; i < ops.length; i += 37) {
    const r = match(ops, i, sites, slots, tags, fn);
    if (!r || r.pair.owner !== owner || r.pair.parent !== parent || r.pair.cell !== cell || r.raw !== first.raw) break;
    rows.push(r);
  }
  if (rows.length < 2) return;
  const { slotOf } = lookup;
  const load = (slot: number): Instr[] => [get(view), n(slot), { op: "array.get", typeIdx: receiverViewType(slots) }];
  const warm: Instr[] = [
    get(view),
    { op: "ref.is_null" },
    miss,
    get(parent),
    { op: "ref.is_null" },
    miss,
    get(parent),
    field(slots.object, OBJECT_FIELD.flags),
    miss,
    get(owner),
    field(slots.object, OBJECT_FIELD.proto),
    get(parent),
    { op: "ref.eq" },
    eqz,
    miss,
  ];
  // Null in a private group slot proves every own entry was absent at once.
  // All insertions retire this vector in place, including the group slot.
  const absent: Instr[] = rows.flatMap(({ pair }): Instr[] => [
    ...load(slotOf(pair.own)),
    { op: "ref.is_null" },
    eqz,
    { op: "br_if", depth: 1 },
  ]);
  warm.push(...load(ready), { op: "ref.is_null" }, eqz, {
    op: "if",
    blockType: empty,
    then: [
      ...absent,
      get(view),
      n(ready),
      { op: "ref.null", typeIdx: slots.propEntry },
      { op: "array.set", typeIdx: receiverViewType(slots) },
    ],
  });
  const exit: Instr[] = [];
  const initialSize = locals.length;
  for (const { pair, use, base, read, proof } of rows) {
    const { tag } = proof;
    // Same invariant as boundFieldValue. The sentinel, deleted entry and
    // accessor have a null payload. A sealed closure type proves non-null.
    const mask = use.check[1],
      bits = use.check[3];
    if (
      mask?.op !== "i32.const" ||
      bits?.op !== "i32.const" ||
      mask.value !== (flags.accessor | flags.tombstone) ||
      bits.value !== 0
    )
      return;
    warm.push(
      ...load(slotOf(pair.inherited)),
      tee(cell),
      read,
      tee(temp),
      { op: "ref.test", typeIdx: tag.type },
      eqz,
      miss,
      get(temp),
      { op: "ref.cast", typeIdx: tag.type },
      field(tag.type, tag.field),
      n(tag.tag),
      { op: "i32.ne" },
      miss,
    );
    // The rejection path should not emit the original fast probes again.
    // Keep the surrounding blocks so the existing rejection depths still apply.
    const fallback = resolveInheritedPair(pair, lookup, rewrite, use);
    const [save, check] = proof.body;
    if (
      proof.body.length !== 2 ||
      locals.length !== initialSize ||
      save?.op !== "local.set" ||
      check?.op !== "block" ||
      check.body[0]?.op !== "block"
    )
      return;
    const slow: Instr[] = [
      { op: "block", blockType: empty, body: fallback },
      base,
      read,
      save,
      { ...check, body: check.body.slice(1) },
    ];
    const member = outline(mod, fn, slow, locals, temp + 1, pair.own.key, slotOf(pair.own), slotOf(pair.inherited));
    if (!member) return;
    exit.push(...member);
  }
  const parentChecked =
    dispatch && owner === dispatch.owner && parent === dispatch.parent ? dispatch.checked : undefined;
  if (parentChecked !== undefined) warm.push(n(1), set(parentChecked));
  warm.push(get(temp), set(first.raw), ...first.proof.restore, { op: "br", depth: 1 });

  const op: Instr = { op: "block", blockType: empty, body: [{ op: "block", blockType: empty, body: warm }, ...exit] };
  return { op, count: rows.length * 37, parentChecked };
}
