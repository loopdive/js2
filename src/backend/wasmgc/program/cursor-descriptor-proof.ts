// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { asciiTokenRegionOperand } from "../../../shared/contracts/ascii-token-region.js";
import { i32Const as n, localGet as get, localTee as tee } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { descriptorUse } from "./own-layout-read.js";
import type { HelperSites } from "./receiver-helper-sites.js";
import type { HelperLookup } from "./receiver-helper-lookup.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

const empty = { kind: "empty" } as const;
const eqz: NeutralInstr = { op: "i32.eqz" };
const local = (op: NeutralInstr | undefined) => (op?.op === "local.get" ? op.index : undefined);
const literal = (op: NeutralInstr | undefined) => (op?.op === "i32.const" ? op.value : undefined);
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});

export const writesDescriptorFlags = (op: NeutralInstr, slots: NativeReceiverSlots) =>
  op.op === "record.set" && op.type === slots.propEntry && op.field === PROP_ENTRY_FIELD.flags;

function localWrites(ops: NeutralInstr[], index: number) {
  let count = 0;
  walkInstructionDag(ops, (op) => {
    if (isLocalAccess(op) && op.index === index && op.op !== "local.get") count++;
  });
  return count;
}

/** Every native flags writer must either identify its own owner or prove
 * that it is operating on a native Array, which never holds this marker. */
export function cursorDescriptorWriters(mod: PhysicalModuleStorage<NeutralInstr>, slots: NativeReceiverSlots) {
  const known = slots.descriptorWriters;
  if (!known) return;
  const match = directCallMatcher(mod);
  const owners = new Map<number, number>();
  for (const [index, fn] of mod.functions.entries()) {
    let writes = 0;
    walkInstructionDag(fn.body, (op) => {
      if (writesDescriptorFlags(op, slots)) writes++;
    });
    if (!writes) continue;
    if (index === slots.insert || index === known.data || index === known.accessor) {
      // These registered native functions update the table of argument zero.
      if (localWrites(fn.body, 0) !== 0) return;
      owners.set(index, 0);
    } else if (index === known.delete) {
      const at = fn.body.findIndex((op, i) => match(op, slots.findOwn) && local(fn.body[i - 1]) === 1);
      const [owner, nonNull] = fn.body.slice(at - 3, at - 1);
      if (
        at < 3 ||
        owner?.op !== "local.tee" ||
        nonNull?.op !== "object.non_null" ||
        localWrites(fn.body, owner.index) !== 1
      )
        return;
      owners.set(index, owner.index);
    } else if (index === known.pop) {
      const body = fn.body[0];
      if (body?.op !== "block" || body.blockType.kind !== "empty") return;
      const at = body.body.findIndex((op, i, ops) => {
        const owner = local(ops[i - 3]);
        const getFlags = ops[i - 2],
          inverse = ops[i + 1],
          exit = ops[i + 2];
        return (
          op.op === "i32.and" &&
          owner !== undefined &&
          getFlags?.op === "record.get" &&
          getFlags.type === slots.object &&
          getFlags.field === OBJECT_FIELD.flags &&
          literal(ops[i - 1]) === flags.arrayExotic &&
          inverse?.op === "i32.eqz" &&
          exit?.op === "br_if" &&
          exit.depth === 0 &&
          localWrites(fn.body, owner) === 1
        );
      });
      if (at < 0 || body.body.slice(at + 3).filter((op) => writesDescriptorFlags(op, slots)).length !== writes) return;
    } else return;
  }
  return owners;
}

const fields = ["position", "input", "start", "options"] as const;
const writable = (index: number) => index === 0 || index === 2;
const pureBetween = new Set([
  "local.get",
  "local.set",
  "local.tee",
  "i32.const",
  "record.get",
  "integer.unbox",
  "object.is",
  "object.as",
  "i32.eqz",
  "i32.lt_s",
  "i32.gt_u",
  "i32.ge_u",
  "br_if",
  "if",
]);

type Use = Pick<NonNullable<ReturnType<typeof descriptorUse>>, "save" | "check">;
type Site = { at: number; end: number; key: number; writable: boolean; use: Use };
type Sites = readonly Site[];

function cursorDescriptorUse(ops: NeutralInstr[], start: number, entry: number) {
  const use = descriptorUse(ops, start, entry);
  const data = flags.accessor | flags.tombstone;
  if (use) {
    const mask = literal(use.check[1]);
    const bits = literal(use.check[3]);
    if (
      use.slow.some((op) => op.op === "br_if" && op.depth !== 1) ||
      !((mask === data && bits === 0) || (mask === (data | flags.writable) && bits === flags.writable))
    )
      return;
    return { use, length: 11, writable: bits === flags.writable };
  }
  // Read-only probes can branch directly on the mask without comparing to zero.
  const [save, load, nil, absent, again, read, mask, and, reject] = ops.slice(start, start + 9);
  if (
    save?.op !== "local.set" ||
    local(load) !== save.index ||
    nil?.op !== "object.is_null" ||
    absent?.op !== "br_if" ||
    absent.depth !== 0 ||
    local(again) !== save.index ||
    read?.op !== "record.get" ||
    read.type !== entry ||
    read.field !== PROP_ENTRY_FIELD.flags ||
    mask?.op !== "i32.const" ||
    mask.value !== data ||
    and?.op !== "i32.and" ||
    reject?.op !== "br_if" ||
    reject.depth !== 0
  )
    return;
  return { use: { save, check: [read, mask, and] }, length: 9, writable: false };
}

function pureGap(ops: NeutralInstr[], begin: number, end: number, receiver: number) {
  if (begin > end) return false;
  let pure = true;
  walkInstructionDag(ops.slice(begin, end), (op) => {
    if (!pureBetween.has(op.op) || (isLocalAccess(op) && op.op !== "local.get" && op.index === receiver)) pure = false;
  });
  return pure;
}

/** Dispatch retains its explicit four operands. Other registered native
 * scanners can share the longest group of own cells under one miss label. */
export function cursorDescriptorSites(
  ops: NeutralInstr[],
  slots: NativeReceiverSlots,
  helper: HelperSites,
  receiver: number,
  dispatch = true,
): Sites | undefined {
  const probes = helper.get(ops);
  if (!probes) return;
  let group: Site[] = [];
  let best: Sites = [];
  for (const [at, probe] of probes) {
    if (local(ops[at]) !== receiver) continue;
    if (dispatch && local(ops[at + 2]) !== asciiTokenRegionOperand(fields[group.length]!)) continue;
    const checked = cursorDescriptorUse(ops, at + 4, slots.propEntry);
    if (
      !probe.proven ||
      probe.owner !== undefined ||
      !checked ||
      checked.use.save.index === receiver ||
      (dispatch && (checked.length !== 11 || checked.writable !== writable(group.length)))
    ) {
      if (dispatch) return;
      group = [];
      continue;
    }
    const previous = group.at(-1);
    if (previous && (!pureGap(ops, previous.end, at, receiver) || group.some(({ key }) => key === probe.key))) {
      if (dispatch) return;
      group = [];
    }
    group.push({ at, key: probe.key, end: at + 4 + checked.length, writable: checked.writable, use: checked.use });
    if (dispatch && group.length === fields.length) return group;
    if (!dispatch && group.length > best.length) best = [...group];
    if (group.length === fields.length) break;
  }
  if (!dispatch && best.length >= 2) return best;
}

export function validateCursorDescriptors(
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  plan: Sites,
  marker: number,
  sentinel: number,
  receiver: number,
  view: number,
  cell: number,
): NeutralInstr[] {
  return [
    get(view),
    n(marker),
    { op: "sequence.get", type: receiverViewType(slots) },
    { op: "global.get", index: sentinel },
    { op: "object.same" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(receiver),
        { op: "object.is", type: lookup.receiver },
        eqz,
        { op: "br_if", depth: 1 },
        ...plan.flatMap(({ key, use }): NeutralInstr[] => [
          get(receiver),
          { op: "object.non_null" },
          { op: "global.get", index: key },
          ...lookup.resolve({ key, proven: true }),
          tee(cell),
          { op: "object.is_null" },
          { op: "br_if", depth: 1 },
          get(cell),
          ...use.check,
          { op: "br_if", depth: 1 },
        ]),
        // A non-sentinel marker denotes these exact cells on this owner.
        get(view),
        n(marker),
        get(cell),
        { op: "sequence.set", type: receiverViewType(slots) },
      ],
    },
  ];
}

export function appendCursorDescriptorRetirement(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  markers: readonly number[],
  sentinel: number,
) {
  const typeIdx = indexPhysicalTypes(mod.types).entries.length;
  mod.types.push({ kind: "func", params: [{ kind: "anyref" }], results: [] });
  const save = markers.length > 1;
  return (
    mod.functions.push({
      name: "__retire_cursor_descriptor_proof",
      typeIdx,
      exported: false,
      locals: save ? [{ name: "view", type: { kind: "ref_null", typeIdx: receiverViewType(slots) } }] : [],
      body: [
        get(0),
        { op: "object.is", type: lookup.receiver },
        {
          op: "if",
          blockType: empty,
          then: [
            get(0),
            { op: "object.as", type: lookup.receiver },
            field(lookup.receiver, lookup.resolved),
            ...(save ? [tee(1)] : []),
            ...markers.flatMap((marker, index): NeutralInstr[] => [
              ...(index > 0 ? [get(1)] : []),
              n(marker),
              { op: "global.get", index: sentinel },
              { op: "sequence.set", type: receiverViewType(slots) },
            ]),
          ],
        },
      ],
    }) - 1
  );
}
