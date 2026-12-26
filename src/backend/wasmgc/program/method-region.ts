// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { isLocalAccess, walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { checkedMethodGroup } from "./nested-field-proof.js";
import type { NestedReceiverPlan } from "./nested-receiver-fields.js";
import type { HelperSites } from "./receiver-helper-sites.js";
import type { HelperLookup } from "./receiver-helper-lookup.js";
import { checkReceiverParent, inheritedPair, resolveInheritedPair } from "./inherited-layout-pair.js";
import { descriptorUse } from "./own-layout-read.js";
import type { cursorMethodTags } from "./cursor-method-tags.js";
import { outline } from "./outlined-method-region.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { ValType } from "../../../wasm/model/instructions.js";
const empty = { kind: "empty" } as const;
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };
type Tags = NonNullable<ReturnType<typeof cursorMethodTags>>;
function match(ops: NeutralInstr[], i: number, sites: HelperSites, slots: NativeReceiverSlots, tags: Tags, fn: number) {
  const pair = inheritedPair(ops, i, sites, slots.object);
  if (!pair?.own.proven || !pair.inherited.proven) return;
  const use = descriptorUse([{ op: "local.set", index: pair.cell }, ...ops.slice(i + 7, i + 17)], 0, slots.propEntry);
  const base = ops[i + 17],
    read = ops[i + 18];
  if (
    !use ||
    base?.op !== "local.get" ||
    base.index !== pair.cell ||
    read?.op !== "record.get" ||
    read.type !== slots.propEntry ||
    read.field !== PROP_ENTRY_FIELD.value
  )
    return;
  const proof = tags(fn, ops, i + 19);
  if (!proof?.closed || proof.consumed !== 18) return;
  const raw = proof.value;
  if ([pair.owner, pair.parent, pair.cell, pair.key].includes(raw)) return;
  return { pair, use, base, read, proof, raw };
}
/** A later outlined miss takes scratch as an input even when its source
 * probe overwrites it before use. Keep the original value whenever a suffix
 * can read it. Inspect every parent of a shared arm and decline back edges. */
export function deadScratch(body: NeutralInstr[], site: NeutralInstr[], end: number, local: number) {
  const memo = new Map<NeutralInstr[], { contains: boolean; reads: boolean }>();
  let live = false;
  function scan(ops: NeutralInstr[]): { contains: boolean; reads: boolean } {
    const prior = memo.get(ops);
    if (prior) return prior;
    let contains = ops === site;
    let reads = false;
    for (let i = ops.length - 1; i >= 0; --i) {
      const op = ops[i]!;
      if (ops === site && i === end - 1 && reads) live = true;
      if (isLocalAccess(op) && op.index === local) reads = op.op === "local.get";
      const suffix = reads;
      walkChildren(op, (child) => {
        const part = scan(child);
        if (part.contains) {
          contains = true;
          if (suffix || (op.op !== "block" && op.op !== "if")) live = true;
        }
        reads ||= part.reads;
      });
    }
    const result = { contains, reads };
    memo.set(ops, result);
    return result;
  }
  return scan(body).contains && !live;
}

export function methodGroup(
  ops: NeutralInstr[],
  start: number,
  sites: HelperSites,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  tags: Tags,
  fn: number,
  ready: number | undefined,
  view: number,
  temp: number,
  mod: PhysicalModuleStorage<NeutralInstr>,
  locals: readonly { type: ValType }[],
  rewrite: (ops: NeutralInstr[]) => NeutralInstr[],
  dispatch?: { owner: number; parent: number; checked: number },
  nested?: NestedReceiverPlan,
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
  const sameParent = dispatch && owner === dispatch.owner && parent === dispatch.parent;
  if (ready !== undefined && rows.length < 2) return;
  const { slotOf } = lookup;
  const load = (slot: number): NeutralInstr[] => [
    get(view),
    n(slot),
    { op: "sequence.get", type: receiverViewType(slots) },
  ];
  // A later region can reuse only the dispatch parent proof. Recheck
  // shadowing at each site. A cold predecessor
  // leaves checked at zero, so the outlined lookup still runs in order.
  const warm: NeutralInstr[] = [];
  if (ready === undefined) {
    if (!sameParent) return;
    warm.push(get(dispatch.checked), eqz, miss);
  }
  warm.push(get(view), { op: "object.is_null" }, miss);
  if (ready !== undefined) warm.push(...checkReceiverParent(owner, parent, slots));
  // Null in a private group slot proves every own entry was absent at once.
  // All insertions retire this vector in place, including the group slot.
  const absent: NeutralInstr[] = rows.flatMap(({ pair }): NeutralInstr[] => [
    ...load(slotOf(pair.own)),
    { op: "object.is_null" },
    eqz,
    { op: "br_if", depth: ready === undefined ? 0 : 1 },
  ]);
  if (ready === undefined) warm.push(...absent);
  else
    warm.push(...load(ready), { op: "object.is_null" }, eqz, {
      op: "if",
      blockType: empty,
      then: [
        ...absent,
        get(view),
        n(ready),
        { op: "object.null", type: slots.propEntry },
        { op: "sequence.set", type: receiverViewType(slots) },
      ],
    });
  const exit: NeutralInstr[] = [];
  const checks: NeutralInstr[] = [];
  const entries: { slot: number; key: number }[] = [];
  let restore: NeutralInstr[] = [];
  const initialSize = locals.length;
  for (const { pair, use, base, read, proof } of rows) {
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
    const slot = slotOf(pair.inherited);
    entries.push({ slot, key: pair.own.key });
    // A hit still has to leave the last selected cell and value in scratch.
    restore = [...load(slot), tee(cell), read, set(temp)];
    checks.push(...restore, ...proof.guard(temp));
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
    const slow: NeutralInstr[] = [
      { op: "block", blockType: empty, body: fallback },
      base,
      read,
      save,
      { ...check, body: check.body.slice(1) },
    ];
    const member = outline(mod, fn, slow, locals, temp + 1, pair.own.key, slotOf(pair.own), slot);
    if (!member) return;
    exit.push(...member);
  }
  warm.push(...checkedMethodGroup(mod, slots, nested, view, first.proof.closureRoot, entries, checks, restore));
  const parentChecked = ready !== undefined && sameParent ? dispatch.checked : undefined;
  if (parentChecked !== undefined) warm.push(n(1), set(parentChecked));
  if (!deadScratch(mod.functions[fn]!.body, ops, start + rows.length * 37, first.raw))
    warm.push(get(temp), set(first.raw), ...first.proof.restore);
  warm.push({ op: "br", depth: 1 });

  const op: NeutralInstr = {
    op: "block",
    blockType: empty,
    body: [{ op: "block", blockType: empty, body: warm }, ...exit],
  };
  return { op, count: rows.length * 37, parentChecked };
}
