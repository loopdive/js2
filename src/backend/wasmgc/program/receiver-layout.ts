// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { RowRetirement } from "../startup/own-data-rows.js";
import { specializeCursorContext } from "./cursor-context-fields.js";
import { installNestedProof } from "./nested-field-proof.js";
import {
  nestedCursorSites,
  type NestedReceiverPlan,
  nestedReceiverCandidates,
  lowerNestedReceiverReads,
} from "./nested-receiver-fields.js";
import { descriptorUse, readOwnLayout } from "./own-layout-read.js";
import {
  appendCursorDescriptorRetirement,
  cursorDescriptorSites,
  cursorDescriptorWriters,
  validateCursorDescriptors,
  writesDescriptorFlags,
} from "./cursor-descriptor-proof.js";
import { BUILTIN_GUARDED_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import { ifEmpty, localGet as get, localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { planReceiverReads, boundTail, receiverReadSearch, type ReceiverReadPlan } from "./receiver-read-plan.js";
import { walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { lowerReceiverFieldStorage, objectSubclasses } from "./receiver-field-storage.js";
import { lowerModuleFieldStorage, type ModuleFieldStorage } from "./module-field-storage.js";
import { specializeModuleFields } from "./module-field-reads.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { inheritedPair, preservesPair, readInheritedPair } from "./inherited-layout-pair.js";
import { type HelperLookup, helperLayout } from "./receiver-helper-lookup.js";
import {
  type HelperSites,
  nativeCursorReceiver,
  receiverHelperSites,
  receiverPrologue,
} from "./receiver-helper-sites.js";
import {
  createReceiverLayoutBodies,
  mayReplaceTable,
  receiverViewType,
  type NativeReceiverSlots,
  type ReceiverReadTargets,
} from "./receiver-layout-bodies.js";
import { trailingFieldTests } from "./chained-field-tests.js";
import { inlineBoundFieldTests } from "./literal-field-tests.js";
import { descriptorValueStore } from "./literal-property-key.js";
import { planReceiverWrites, type ReceiverOwnSetter } from "./receiver-writes.js";

import { reserveFourCopySlots, specializeBoundFourCopies } from "./bound-four-copies.js";
import { installSourceClosureCallProof } from "./source-closure-call-proof.js";
import { planGroups } from "./bound-groups.js";
import { cursorMethodTags } from "./cursor-method-tags.js";
import { methodGroup } from "./method-region.js";
import { asciiDispatchParent } from "./ascii-dispatch-parent.js";
import { localsWritten, rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";

const RECORD_WRITES = seek(["record.set"]);
const STATE_WRITES = seek(["global.set", "record.set", "sequence.set", "sequence.fill", "sequence.copy"]);

// Bound the per-object vector, and skip runtime support for just a handful of reads.
const MAX_KEYS = 384;
const MIN_READS = 8;
/** (#9698) The later passes also serve the reads outside methods, most of a program whose methods run on structs. */
const MIN_OTHER_READS = 64;
type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
type Bodies = ReturnType<typeof createReceiverLayoutBodies>;
type CursorProof = { marker: number; plan: NonNullable<ReturnType<typeof cursorDescriptorSites>>; ops: NeutralInstr[] };

function structuralWrite(
  op: NeutralInstr,
  slots: NativeReceiverSlots,
): op is Extract<NeutralInstr, { op: "record.set" }> {
  return (
    op.op === "record.set" &&
    op.type === slots.object &&
    (op.field === OBJECT_FIELD.count || op.field === OBJECT_FIELD.proto || op.field === OBJECT_FIELD.flags)
  );
}

/** Grow rehashes the same live entries. Insert, the fresh-record initializers and the copy of a table publish
 * additions via count. Deletion tombstones the old cell, and accessor conversion clears
 * its value in place. A new owner that can detach a cell needs a proof. */
function structuralWriters(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
): ReadonlySet<number> | undefined {
  // assignOwn writes only its private gatherInOrder sequence. It adds target keys
  // through defineData and updates existing values in place. It cannot replace a table.
  const allowed = new Set([slots.insert, slots.grow, slots.copyOwn, slots.assignOwn, ...slots.initializers]);
  const writers = new Set<number>();
  for (const [i, fn] of mod.functions.entries()) {
    for (const row of rowsOf(fn.body, STATE_WRITES)) {
      const { op } = siteAt(row);
      if (structuralWrite(op, slots)) writers.add(i);
      if (
        (op.op === "global.set" && op.index === slots.state && i !== slots.initialize) ||
        (op.op === "record.set" &&
          op.type === slots.object &&
          op.field === OBJECT_FIELD.props &&
          !mayReplaceTable(slots, i)) ||
        (op.op === "sequence.set" && op.type === slots.propMap && !allowed.has(i)) ||
        (op.op === "sequence.fill" && op.type === slots.propMap) ||
        (op.op === "sequence.copy" && op.to === slots.propMap)
      )
        return;
    }
  }
  return writers;
}

function rewriteFunction(
  fn: WasmFunction<NeutralInstr>,
  params: number,
  fields: readonly { type: ValType }[],
  slots: NativeReceiverSlots,
  bodies: Bodies,
  children: Children,
  indices: ReadonlyMap<number, number>,
  lookup: HelperLookup,
  helper: HelperSites | undefined,
  chain: ReturnType<typeof trailingFieldTests>,
  method?: ReceiverReadPlan,
  tags?: ReturnType<typeof cursorMethodTags>,
  index?: number,
  witness?: number,
  cursorReceiver?: number,
  dispatch?: { owner: number; parent: number },
  cursorProof?: CursorProof,
  descriptorRetirement?: { owner: number; function: number },
  nested?: { plan: NestedReceiverPlan; refill?: number },
): WasmFunction<NeutralInstr> {
  const locals = [...fn.locals];
  const local = (type: ValType) => params + locals.push({ name: "rv" + locals.length, type }) - 1;
  const layouts = new Map<number, number>();
  let readValue: number | undefined;
  let dispatchParent: number | undefined;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const shared = new WeakSet<NeutralInstr[]>();
  if (helper) {
    const seen = new WeakSet<NeutralInstr[]>([fn.body]);
    walkInstructionDag(fn.body, (op) =>
      walkChildren(op, (ops) => {
        if (seen.has(ops)) shared.add(ops);
        else seen.add(ops);
      }),
    );
  }
  const rewrite = (ops: NeutralInstr[], inherited?: ReadonlyMap<number, number>): NeutralInstr[] => {
    const existing = memo.get(ops);
    if (existing) return existing;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    const sites = method?.reads.get(ops);
    const tails = method?.tails?.get(ops);
    const probes = helper?.get(ops);
    const cursorSites = cursorProof?.ops === ops ? cursorProof.plan : undefined;
    const nestedSites =
      nested &&
      helper &&
      cursorReceiver !== undefined &&
      fn.body[0]?.op === "block" &&
      fn.body[0].body === ops &&
      fn.body.length === 2 &&
      fn.body[1]?.op === "i32.const" &&
      fn.body[1].value === -1 &&
      !shared.has(ops)
        ? nestedCursorSites(
            bodies.module,
            slots,
            nested.plan,
            ops,
            helper.provenKeys,
            cursorReceiver,
            local,
            bodies.sentinel,
            cursorSites?.at(-1),
          )
        : undefined;
    if (nested && nestedSites) nested.refill = nestedSites.refill;
    const views = new Map(shared.has(ops) ? undefined : inherited);
    const boundView = (receiver: number) => {
      let view = views.get(receiver);
      if (view === undefined) {
        view = local({ kind: "ref_null", typeIdx: receiverViewType(slots) });
        views.set(receiver, view);
        // The private receiver subtype initializes an immutable vector.
        // On any other receiver, use the same unresolved sentinel as the
        // ordinary field binder. That leaves no null view on cursor data probes.
        out.push(...bodies.view(receiver, view, receiver !== cursorReceiver));
      }
      return view;
    };
    // Layout identity survives runtime calls. Writes to a local, including
    // writes inside control flow, can change which object the local denotes.
    const invalidate = (nested: NeutralInstr[]) => localsWritten(nested).forEach((local) => views.delete(local));
    const invalidateAll = (instructions: NeutralInstr[]) => {
      for (const op of instructions) {
        if (op.op === "local.set" || op.op === "local.tee") views.delete(op.index);
        walkChildren(op, invalidate);
      }
    };
    let cell: number | undefined, pairParent: number | undefined;
    let previous: ReturnType<typeof inheritedPair>;
    const sameValue = (op: Extract<NeutralInstr, { op: "call" }>) =>
      slots.cursor !== undefined && physicalFunctionIndex(bodies.module, op.funcIdx) === slots.cursor.sameValue;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      const tail = tails?.get(i);
      const key = tail ?? sites?.get(i);
      const slot = key === undefined ? undefined : indices.get(key);
      const probe = probes?.get(i);
      const pair = probe && helper && inheritedPair(ops, i, helper, slots.object);
      if (previous && !pair && !preservesPair(op, previous, sameValue)) previous = undefined;
      const admitted = cursorSites?.find(({ at }) => at === i);
      if (admitted && cursorProof && cursorReceiver !== undefined) {
        const view = boundView(cursorReceiver);
        if (admitted === cursorSites?.[0]) {
          cell ??= local({ kind: "ref_null", typeIdx: slots.propEntry });
          out.push(
            ...validateCursorDescriptors(
              slots,
              lookup,
              cursorProof.plan,
              cursorProof.marker,
              bodies.sentinel,
              cursorReceiver,
              view,
              cell,
            ),
          );
        }
        out.push(
          { op: "local.get", index: view },
          { op: "i32.const", value: lookup.ownSlot(admitted.key)! },
          { op: "sequence.get", type: receiverViewType(slots) },
          admitted.use.save,
        );
        layouts.delete(admitted.use.save.index);
        views.delete(admitted.use.save.index);
        previous = undefined;
        i = admitted.end - 1;
      } else if (pair) {
        const view = boundView(pair.owner);
        if (tags && index !== undefined && (witness !== undefined || dispatchParent !== undefined) && helper) {
          const temp = params + locals.length;
          const region = methodGroup(
            ops,
            i,
            helper,
            slots,
            lookup,
            tags,
            index,
            witness,
            view,
            temp,
            bodies.module,
            locals,
            rewrite,
            dispatch && { ...dispatch, checked: dispatchParent ?? temp + 2 },
            nested?.plan,
          );
          if (region) {
            local({ kind: "anyref" });
            local({ kind: "i32" });
            if (region.parentChecked !== undefined) {
              dispatchParent = region.parentChecked;
              locals.push({ name: "dispatchParentChecked", type: { kind: "i32" } });
            }
            witness = undefined;
            previous = undefined;
            out.push(region.op);
            invalidateAll(ops.slice(i, i + region.count));
            i += region.count - 1;
            continue;
          }
        }
        const reuse = previous?.owner === pair.owner && previous.parent === pair.parent;
        previous = pair;
        pairParent ??= local({ kind: "i32" });
        // The pair leaves its selected cell in a local. Attach the adjacent
        // descriptor use to the same guard, retaining both original slow exits.
        const use = descriptorUse(
          [{ op: "local.set", index: pair.cell }, ...ops.slice(i + 7, i + 17)],
          0,
          slots.propEntry,
        );
        const checkedParent =
          dispatch?.owner === pair.owner && dispatch.parent === pair.parent ? dispatchParent : undefined;
        out.push(readInheritedPair(pair, slots, lookup, view, rewrite, reuse, use, pairParent, checkedParent));
        const count = use ? 17 : 7;
        invalidateAll(ops.slice(i, i + count));
        i += count - 1;
      } else if (nestedSites?.sites.has(i) && cursorReceiver !== undefined) {
        previous = undefined;
        out.push(...nestedSites.sites.get(i)!(boundView(cursorReceiver)));
        const end = nestedSites.end(i);
        invalidateAll(ops.slice(i, end));
        i = end - 1;
      } else if (probe) {
        previous = undefined;
        // Preserve the actual base, its null check, and the evaluated key. Replace only the callee.
        const fallback: NeutralInstr[] = [op, ops[i + 1]!, ops[i + 2]!, ...lookup.resolve(probe)];
        if (probe.proven && probe.owner === undefined && op.op === "local.get") {
          const view = boundView(op.index);
          cell ??= local({ kind: "ref_null", typeIdx: slots.propEntry });
          const use = descriptorUse(ops, i + 4, slots.propEntry);
          out.push(readOwnLayout(slots, lookup.slotOf(probe), view, cell, fallback, use, op.index === cursorReceiver));
          if (use) {
            views.delete(use.save.index);
            i += 14;
            continue;
          }
        } else out.push(...fallback);
        i += 3;
      } else if (slot !== undefined && op.op === "local.get") {
        previous = undefined;
        let layout = layouts.get(op.index);
        if (layout === undefined) {
          layout = local({ kind: "ref_null", typeIdx: receiverViewType(slots) });
          layouts.set(op.index, layout);
        }
        readValue ??= local({ kind: "anyref" });
        if (tail !== undefined) {
          out.push(boundTail(slots, layout, slot, readValue, params, locals, ops.slice(i, i + 3)));
          i += 2;
        } else {
          if (ops === fn.body && i === chain?.start)
            out.push(chain.guard(layout, slot, params + locals.length, locals));
          out.push(...bodies.read(get(layout), readValue, op, ops[i + 1]!, ops[i + 2]!, slot));
          i += 3;
        }
      } else if (descriptorRetirement && writesDescriptorFlags(op, slots)) {
        out.push(
          { op: "local.get", index: descriptorRetirement.owner },
          { op: "call", funcIdx: descriptorRetirement.function },
          op,
        );
      } else if (structuralWrite(op, slots)) {
        // Preserve the evaluated operands and invalidate the vector itself. A caller
        // paused inside a nested call may already have the same vector in a local.
        const value = local(fields[op.field]!.type);
        const base = local({ kind: "ref_null", typeIdx: slots.object });
        const [current, mask, clear] = ops.slice(i - 3, i);
        const clearsGuard =
          op.field === OBJECT_FIELD.flags &&
          current?.op === "record.get" &&
          current.type === slots.object &&
          current.field === OBJECT_FIELD.flags &&
          mask?.op === "i32.const" &&
          mask.value === ~BUILTIN_GUARDED_FLAG &&
          clear?.op === "i32.and";
        const retire: NeutralInstr = { op: "call", funcIdx: bodies.retire };
        out.push(
          set(value),
          ...(clearsGuard
            ? [
                set(base),
                get(base),
                { op: "record.get", type: slots.object, field: OBJECT_FIELD.flags } as const,
                get(value),
                { op: "i32.ne" } as const,
                // `beforeEffectiveWrite` also clears an already-clear bit on
                // ordinary value writes. Keep the live view only for this no-op.
                ifEmpty([get(base), retire]),
              ]
            : ([{ op: "local.tee", index: base }, retire] satisfies NeutralInstr[])),
          get(base),
          get(value),
          op,
        );
      } else {
        if (op.op === "local.tee" || op.op === "local.set") views.delete(op.index);
        // Consider writes in every arm before transferring a vector. This
        // covers loop backedges and throws from a try body into its catch.
        else if (views.size) walkChildren(op, invalidate);
        const written = helper?.storeKey?.(ops, i);
        out.push(
          written === undefined
            ? children(op, (body) => rewrite(body, views))
            : descriptorValueStore(bodies.module, slots, written),
        );
      }
    }
    return out;
  };
  const body = rewrite(fn.body);
  if (!helper && !descriptorRetirement && locals.length === fn.locals.length) return fn;
  // The method receiver is available after its saved receiver store. Arguments are live at entry.
  for (const [owner, layout] of layouts) {
    body.splice(method?.prologueEnd ?? 0, 0, ...bodies.view(owner, layout));
  }
  return { ...fn, body, locals };
}

// A subclass writing structural fields would bypass the parent's retirement.
function canRetireParents(
  mod: PhysicalModuleStorage<NeutralInstr>,
  types: ReturnType<typeof indexPhysicalTypes>["entries"],
  object: number,
) {
  const subclasses = objectSubclasses(types, object);
  if (!subclasses.size) return true;
  for (const fn of mod.functions)
    for (const row of rowsOf(fn.body, RECORD_WRITES)) {
      const { op } = siteAt(row);
      if (
        op.op === "record.set" &&
        subclasses.has(op.type) &&
        (op.field === OBJECT_FIELD.count ||
          op.field === OBJECT_FIELD.flags ||
          op.field === OBJECT_FIELD.proto ||
          op.field === OBJECT_FIELD.props)
      )
        return false;
    }
  return true;
}

/** Whether the program calls `reader` at `count` places or more. */
function hasReads(mod: PhysicalModuleStorage<NeutralInstr>, reader: number | undefined, count: number): boolean {
  const matches = directCallMatcher(mod);
  let found = 0;
  return (
    reader !== undefined &&
    mod.functions.some((fn) => {
      walkInstructionDag(fn.body, (op) => {
        if (matches(op, reader)) found++;
      });
      return found >= count;
    })
  );
}

/** Only the closed GC projection reaches this pass. No host code can obtain a descriptor
 * or supply a forged subtype. Bail out if structural type equivalence breaks that privacy. */
function planReceiverLayout<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  targets: ReceiverReadTargets,
) {
  const receiver = slots.receiver;
  if (receiver === undefined) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const object = types[slots.object]?.definition;
  const allocation = mod.functions[slots.createWithPrototype]?.body.at(-1);
  if (
    object?.kind !== "struct" ||
    object.superTypeIdx !== -1 ||
    object.final ||
    allocation?.op !== "record.new" ||
    allocation.type !== slots.object
  )
    return;
  const prologue = receiverPrologue(mod, slots, types);
  const frequencies = new Map<number, number>();
  const methods = new Map<number, ReceiverReadPlan>();
  const nested = nestedReceiverCandidates(mod, slots, targets.fused);
  const search = receiverReadSearch(mod, slots, targets);
  for (const [i, fn] of mod.functions.entries()) {
    const type = types[fn.typeIdx]?.definition;
    if (type?.kind !== "func") continue;
    const method = planReceiverReads(mod, slots, search, prologue, fn, type.params, frequencies, nested);
    if (method) methods.set(i, method);
  }
  const reads = [...frequencies.values()].reduce((a, b) => a + b, 0);
  if (reads < MIN_READS && !hasReads(mod, targets.fused, MIN_OTHER_READS)) return;
  const writers = structuralWriters(mod, slots);
  if (!writers || writers.has(slots.createWithPrototype)) return;
  const viewMap = types.length;
  slots = { ...slots, viewMap };
  const receiverType = types.length + 1;
  const indices = new Map(
    [...frequencies]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_KEYS)
      .map(([key], i) => [key, i]),
  );
  const tail = helperLayout(indices.size);
  const helpers = receiverHelperSites(mod, slots, indices, tail.reserve);
  const writes = targets.fused === undefined ? undefined : planReceiverWrites(mod, slots, indices, tail.reserve);
  const replacementGroups = new Map<number, readonly number[]>();
  const copyGroups = new Map<number, readonly number[]>();
  const groups = planGroups(mod, slots, tail, indices, replacementGroups, copyGroups);
  const copyBatches = reserveFourCopySlots(mod, slots, tail);
  const tags = cursorMethodTags(mod, slots);
  const markers = new Map<number, number>();
  // Only a group of inherited methods can publish a marker. Unused slots can
  // push the whole view past the fixed-field budget.
  if (tags)
    for (const id of slots.cursor!.functions)
      if (helpers.get(id)?.hasMethodPair) markers.set(id, tail.reserve(-1 - id, false));
  const dispatchId = slots.cursor?.wordDispatch;
  const cursorPlans = new Map<number, Omit<CursorProof, "marker">>();
  for (const id of slots.cursor?.functions ?? []) {
    const fn = mod.functions[id];
    const helper = helpers.get(id);
    const [block, miss] = fn?.body ?? [];
    const dispatch = id === dispatchId;
    if (
      !fn ||
      !helper ||
      block?.op !== "block" ||
      block.blockType.kind !== "empty" ||
      // For a new scanner the common guard must leave the helper immediately.
      (!dispatch &&
        (fn.body.length !== 2 || !miss || !["i32.const", "f64.const", "object.null", "value.null"].includes(miss.op)))
    )
      continue;
    const owner = nativeCursorReceiver(fn, slots.object);
    const plan = owner === undefined ? undefined : cursorDescriptorSites(block.body, slots, helper, owner, dispatch);
    if (plan) cursorPlans.set(id, { plan, ops: block.body });
  }

  const storeCandidate =
    groups && slots.fieldTest && slots.records?.copy !== undefined && slots.records.replace !== undefined;
  const flagOwners =
    cursorPlans.size || copyBatches.length || storeCandidate ? cursorDescriptorWriters(mod, slots) : undefined;
  const descriptorMarkers: number[] = [];
  const newDescriptorMarker = () => {
    const slot = tail.reserve(Number.MIN_SAFE_INTEGER + descriptorMarkers.length, false);
    descriptorMarkers.push(slot);
    return slot;
  };
  const cursorProofs = new Map<number, CursorProof>();
  const planKey = (plan: CursorProof["plan"]) =>
    plan
      .map(({ key, writable }) => key + "/" + Number(writable))
      .sort()
      .join(",");
  const sharedMarkers = new Map<string, number>();
  const dispatchPlan = dispatchId === undefined ? undefined : cursorPlans.get(dispatchId);
  if (flagOwners && dispatchPlan && dispatchId !== undefined) {
    const marker = newDescriptorMarker();
    cursorProofs.set(dispatchId, { ...dispatchPlan, marker });
    sharedMarkers.set(planKey(dispatchPlan.plan), marker);
  }
  const copyMarkers = new Map<string, number>();
  if (flagOwners) for (const id of copyBatches) copyMarkers.set(id, newDescriptorMarker());
  const nestedPlan = tail.size() <= MAX_KEYS ? nested.reserve(indices, tail.size(), MAX_KEYS + 13) : undefined;
  // Use one spare private cell for the first fused copy/write batch. It
  // participates in the same whole-view and flag-write retirement as copies.
  const end = tail.size() + (nestedPlan ? 1 + nestedPlan.fields.size : 0);
  const storeMarker = flagOwners && storeCandidate && end < MAX_KEYS + 13 ? end : undefined;
  if (storeMarker !== undefined) descriptorMarkers.push(storeMarker);
  const storeOwner =
    storeMarker === undefined
      ? undefined
      : {
          active: false,
          marker: storeMarker,
          object: slots.object,
          stores: new WeakMap<NeutralInstr, NeutralInstr[]>(),
          guards: new WeakMap<NeutralInstr, { original: NeutralInstr[]; typed: NeutralInstr[] }>(),
        };
  // Additional groups use private fields after the existing allocations.
  // In particular, they cannot crowd out the nested fields or store proof.
  const existingSize = end + Number(storeMarker !== undefined);
  let added = 0;
  if (flagOwners)
    for (const [id, cursor] of cursorPlans) {
      if (id === dispatchId) continue;
      const key = planKey(cursor.plan);
      let marker = sharedMarkers.get(key);
      if (marker === undefined) {
        if (added >= 4 || tail.size() > MAX_KEYS) continue;
        marker = existingSize + added++;
        descriptorMarkers.push(marker);
        sharedMarkers.set(key, marker);
      }
      cursorProofs.set(id, { ...cursor, marker });
    }
  const size = existingSize + added;
  slots = { ...slots, viewSize: size };

  return {
    slots,
    receiver,
    types,
    object,
    methods,
    writers,
    viewMap,
    receiverType,
    indices,
    tail,
    helpers,
    writes,
    replacementGroups,
    copyGroups,
    groups,
    tags,
    markers,
    dispatchId,
    flagOwners,
    descriptorMarkers,
    cursorProofs,
    nestedPlan,
    copyMarkers,
    storeMarker,
    storeOwner,
    size,
  };
}

export function specializeReceiverReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  targets: ReceiverReadTargets,
  children: Children,
  trackParents = false,
) {
  const plan = planReceiverLayout(mod, slots, targets);
  if (!plan) return;
  slots = plan.slots;
  const { types, object, methods, viewMap, receiverType, indices, tail, helpers, writes, groups } = plan;
  const { dispatchId, flagOwners, descriptorMarkers, nestedPlan, storeOwner, size } = plan;
  const cursorNested: { plan: NestedReceiverPlan; refill?: number } | undefined = nestedPlan
    ? { plan: nestedPlan }
    : undefined;
  // The ordinary property table is a final array. Keep the private view
  // distinct even in Wasm canonical type comparisons before late lowering.
  const viewType = {
    kind: "sub" as const,
    name: "$ReceiverView",
    superType: null,
    final: false,
    type: {
      kind: "array" as const,
      name: "$ReceiverView",
      element: { kind: "ref_null" as const, typeIdx: slots.propEntry },
      mutable: true,
    },
  };
  const bodies = createReceiverLayoutBodies(
    { ...mod, types: [...mod.types, viewType] },
    slots,
    targets,
    size,
    object,
    receiverType,
  );
  const lookup = tail.emit(bodies.module, slots, receiverType, object.fields.length);
  let moduleFields: ModuleFieldStorage | undefined;
  let objectIdentity: number | undefined;
  let ownSetter: ReceiverOwnSetter | undefined;
  const contextFields: {
    owner: number;
    resolved: number;
    moduleBinder?: number;
    ownSetter?: number;
    flagRetirement?: RowRetirement;
  } = {
    owner: lookup.receiver,
    resolved: lookup.resolved,
  };
  const ids = canonicalTypes(bodies.module.types, new Map(), { id: 0 });
  for (const i of [slots.object, slots.propMap, slots.propEntry, viewMap, receiverType]) {
    if (ids.indexOf(ids[i]!) !== ids.lastIndexOf(ids[i]!)) return;
  }
  const flagRetirement = descriptorMarkers.length
    ? appendCursorDescriptorRetirement(bodies.module, slots, lookup, descriptorMarkers, bodies.sentinel)
    : undefined;
  if (flagRetirement !== undefined && flagOwners)
    contextFields.flagRetirement = { target: flagRetirement, owners: flagOwners };
  let dispatchProof: ReturnType<typeof asciiDispatchParent>;
  const cursorReceivers = new Map<number, number>();
  for (const i of new Set([...methods.keys(), ...plan.writers, ...helpers.keys(), ...(flagOwners?.keys() ?? [])])) {
    const flagOwner = flagOwners?.get(i);
    const fn = mod.functions[i]!;
    const signature = types[fn.typeIdx]?.definition;
    if (signature?.kind !== "func") return;
    const method = methods.get(i);
    const cursorReceiver = slots.cursor?.functions.includes(i) ? nativeCursorReceiver(fn, slots.object) : undefined;
    if (cursorReceiver !== undefined) cursorReceivers.set(i, cursorReceiver);
    if (i === dispatchId && cursorReceiver !== undefined)
      dispatchProof = asciiDispatchParent(mod, slots, i, cursorReceiver, ids);
    const chain =
      signature.results.length === 1
        ? trailingFieldTests(
            bodies.module,
            types,
            slots,
            targets.fused,
            fn.body,
            method?.reads.get(fn.body),
            nestedPlan,
          )
        : undefined;
    bodies.module.functions[i] = rewriteFunction(
      fn,
      signature.params.length,
      object.fields,
      slots,
      bodies,
      children,
      indices,
      lookup,
      helpers.get(i),
      chain,
      method,
      plan.tags,
      i,
      plan.markers.get(i),
      cursorReceiver,
      i === dispatchId ? dispatchProof : undefined,
      plan.cursorProofs.get(i),
      flagOwner !== undefined && flagRetirement !== undefined
        ? { owner: flagOwner, function: flagRetirement }
        : undefined,
      i === dispatchId ? cursorNested : undefined,
    );
  }
  if (dispatchId !== undefined && contextFields.flagRetirement) {
    const keys = helpers.get(dispatchId)?.provenKeys;
    if (keys)
      specializeCursorContext(
        bodies.module,
        slots,
        dispatchId,
        keys,
        contextFields.flagRetirement,
        dispatchProof?.effects?.stableDescriptors,
      );
  }
  const retireParents =
    (trackParents || slots.sourceCallProbe) && canRetireParents(mod, types, slots.object) ? bodies.retire : undefined;
  installSourceClosureCallProof(bodies.module, slots, object, retireParents);
  return {
    module: bodies.module,
    slots,
    retireParents,
    replacementGroups: plan.replacementGroups,
    copyGroups: plan.copyGroups,
    ownSlot: lookup.ownSlot,
    scopeLayout: {
      receiverType,
      receiverField: object.fields.length,
      indices,
      scanKeys: slots.cursor?.arrayScan === undefined ? undefined : helpers.get(slots.cursor.arrayScan)?.provenKeys,
    },
    binder: bodies.binder,
    lowerReads(complete: M, readers: { value?: number; predicate?: number } = {}) {
      if (nestedPlan)
        complete = lowerNestedReceiverReads(
          complete,
          slots,
          nestedPlan,
          bodies.binder,
          bodies.sentinel,
          readers,
          cursorNested?.refill,
        );
      complete = inlineBoundFieldTests(complete, slots, bodies.binder, readers.predicate, readers.value);
      const storage = lowerReceiverFieldStorage(
        bodies.lowerReads(complete, objectIdentity, moduleFields),
        viewMap,
        bodies.sentinel,
        size,
        ownSetter,
        size - tail.size(),
        nestedPlan?.owner,
        storeOwner?.active ? storeOwner : undefined,
      );
      // Inspect each keyed store before nested proof helpers merge them.
      const fields = moduleFields ? lowerModuleFieldStorage(storage, moduleFields, children) : storage;
      return nestedPlan ? installNestedProof(fields, slots, nestedPlan) : fields;
    },
    argumentsLayout: {
      storeMarker: plan.storeMarker,
      storeOwner,
      nestedPlan,
      receiverType,
      field: object.fields.length,
      misses: mod.globals.length + 1,
      receiver: plan.receiver,
      sloppyReceiver: slots.sloppyReceiver,
      propMap: viewMap,
      cursorReceivers,
      wordProof:
        slots.cursor?.wordDispatch !== undefined && slots.cursor.wordEntry !== undefined
          ? {
              dispatch: slots.cursor.wordDispatch,
              dispatchWrites: dispatchProof?.effects?.globals,
              wordEntry: slots.cursor.wordEntry,
              propMap: viewMap,
              propEntry: slots.propEntry,
              hashedString: slots.hashedString,
              binder: bodies.binder,
            }
          : undefined,
    },
    contextFields,
    bindFields: (complete: M, identity?: number) => {
      objectIdentity = identity;
      if (targets.fused === undefined) return complete;
      // Compact allocation selection must see the original constructor Set calls.
      const bound = specializeModuleFields(complete, slots, targets.fused, children, bodies, identity, (storage) => {
        moduleFields = storage;
        contextFields.moduleBinder = storage.binder;
      });
      const written = writes
        ? writes(bound, lookup, children, (setter) => {
            ownSetter = setter;
            contextFields.ownSetter = setter.target;
          })
        : bound;
      const paired = groups ? groups(written, lookup) : written;
      return specializeBoundFourCopies(paired, slots, lookup, plan.copyMarkers, mod.globals.length + 1);
    },
  };
}
