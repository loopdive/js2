// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
  recordGet,
  globalGet,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { isLocalAccess, rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { seek } from "../../../wasm/physical/code-columns.js";
import { projectionRewriter } from "./closed-projection.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { checkedNestedPredicates, proofHit } from "./nested-field-proof.js";
import { nestedFalseFields, type NestedReceiverPlan } from "./nested-receiver-fields.js";
import { emitFalseFieldTests } from "./literal-field-tests.js";
import { receiverViewLength, receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { descriptorValueStore } from "./literal-property-key.js";
import { boundRead, literalCodeUnits } from "./receiver-written-values.js";

const globalStores = seek(["global.set"]);

interface Layout {
  storeOwner?: {
    active: boolean;
    marker: number;
    guards: WeakMap<NeutralInstr, { original: NeutralInstr[]; typed: NeutralInstr[] }>;
  };
  storeMarker: number | undefined;
  nestedPlan: NestedReceiverPlan | undefined;
  receiverType: number;
  field: number;
  copies: ReadonlyMap<number, readonly number[]>;
  pairs: ReadonlyMap<number, readonly number[]>;
  ownSlot: (key: number) => number | undefined;
  binder: number;
  predicate: number;
}
const empty = { kind: "empty" } as const;
const any = { kind: "anyref" } as const;
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const isNull: NeutralInstr = { op: "object.is_null" };
const eqz: NeutralInstr = { op: "i32.eqz" };
const equal: NeutralInstr = { op: "object.same" };
const local = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;

function groupResult(ops: NeutralInstr[], start: number) {
  const [save, raw, nil, fallback, finish] = ops.slice(start, start + 5);
  if (
    save?.op !== "local.set" ||
    !local(raw, save.index) ||
    nil?.op !== "object.is_null" ||
    fallback?.op !== "if" ||
    fallback.blockType.kind !== "val" ||
    fallback.blockType.type.kind !== "anyref" ||
    fallback.else?.length !== 1 ||
    !local(fallback.else[0], save.index)
  )
    return;
  return { save: save.index, finish, end: start + 5 };
}

// The original slow range may write temporaries. Values not explicitly
// reproduced on the hit must be overwritten before the continuation reads them.
function privateSlowLocals(prefix: NeutralInstr[], suffix: NeutralInstr[], preserve: Set<number>, stable: Set<number>) {
  const pending = new Set<number>();
  let unsafe = false;
  walkInstructionDag(prefix, (op) => {
    if (
      op.op === "br" ||
      op.op === "br_if" ||
      op.op === "br_on_non_null" ||
      op.op === "br_table" ||
      op.op === "try_table" ||
      op.op === "rethrow" ||
      op.op === "end"
    )
      unsafe = true;
    if (isLocalAccess(op) && op.op !== "local.get") {
      unsafe ||= stable.has(op.index);
      if (!preserve.has(op.index)) pending.add(op.index);
    }
  });
  if (unsafe) return false;
  for (const op of suffix) {
    if (!pending.size) break;
    if (isLocalAccess(op) && op.op !== "local.get") pending.delete(op.index);
    else
      walkInstructionDag([op], (child) => {
        if (child.op === "local.get" && pending.has(child.index)) unsafe = true;
      });
    if (unsafe) return false;
  }
  return true;
}

function storeGuards(
  slots: NativeReceiverSlots,
  layout: Layout,
  types: ReturnType<typeof indexPhysicalTypes>["entries"],
  marker: number | undefined,
  { view, receiver, owner, cells }: { view: number; receiver: number; owner: number; cells: readonly number[] },
) {
  const { propEntry, object } = slots;
  const viewTypeIdx = receiverViewType(slots);
  const load = (slot: number): NeutralInstr[] => [
    get(view),
    n(slot),
    { op: "sequence.get", type: receiverViewType(slots) },
  ];
  // The proof belongs to one batch and one receiver view. It only
  // certifies descriptor identity and flags. Value writes do not retire it.
  const checks = cells.flatMap((cell, i): NeutralInstr[] => [
    get(cell),
    isNull,
    miss,
    ...maskOwnDataEntryFlags(propEntry, cell, i !== 0),
    n(i === 0 ? 0 : flags.writable),
    { op: "i32.ne" },
    miss,
  ]);
  const validate: NeutralInstr[] = [
    get(receiver),
    { op: "object.is", type: layout.receiverType },
    eqz,
    miss,
    get(receiver),
    { op: "object.as", type: layout.receiverType },
    tee(owner),
    { op: "object.as", type: layout.receiverType },
    recordGet(layout.receiverType, layout.field),
    get(view),
    equal,
    eqz,
    miss,
  ];
  // Receiver flags remain live. Even on a marker hit read the actual
  // current flags on the identity-checked object before any payload store.
  const liveFlags = [get(owner), recordGet(object, OBJECT_FIELD.flags), miss];
  if (marker === undefined) return { load, validate, proof: [...liveFlags, ...checks] };
  const testOwner = [...load(marker), isNull, eqz];
  const cold = (ops: NeutralInstr[]) => ops.map((op): NeutralInstr => (op.op === "br_if" ? { ...op, depth: 1 } : op));
  const publish: NeutralInstr[] = [
    ...cold(liveFlags),
    ...cold(checks),
    get(view),
    n(marker),
    { op: "object.null", type: propEntry },
    { op: "sequence.set", type: viewTypeIdx },
  ];
  const proof: NeutralInstr[] = [...testOwner, { op: "if", blockType: empty, then: publish, else: cold(liveFlags) }];
  const plan = layout.storeOwner;
  const shape = types[layout.receiverType]?.definition;
  if (
    plan &&
    marker === plan.marker &&
    shape?.kind === "struct" &&
    shape.final &&
    shape.superTypeIdx === object &&
    shape.fields[layout.field]?.mutable === false
  ) {
    plan.active = true;
    // Preserve the array implementation. Only a private fixed field
    // can publish a checked receiver instead of the null proof bit.
    const replace = (original: NeutralInstr[], typed: NeutralInstr[]) =>
      plan.guards.set(original[0]!, { original, typed });
    replace(validate, [get(receiver), { op: "object.is", type: COMPARABLE_OBJECT }, eqz, miss]);
    replace(testOwner, [
      get(view),
      recordGet(viewTypeIdx, marker),
      tee(owner),
      get(receiver),
      { op: "object.as", type: COMPARABLE_OBJECT },
      equal,
      eqz,
    ]);
    replace(publish, [
      ...cold(validate),
      ...cold(liveFlags),
      ...cold(checks),
      get(view),
      get(owner),
      { op: "record.set", type: viewTypeIdx, field: marker },
    ]);
  }
  return { load, validate, proof };
}

/** Combine an own copy and own pair of writes across a checked false field.
 * All cached reads and descriptor checks are non-observable. Commit stores
 * only after the full proof, otherwise execute the original range exactly once. */
export function combineBoundStores(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  layout: Layout,
): void {
  if (!slots.fieldTest || !layout.copies.size || !layout.pairs.size || mod.imports.length) return;
  const test = slots.fieldTest;
  let marker = layout.storeMarker;
  const { propMap, propEntry, object } = slots;
  const types = indexPhysicalTypes(mod.types).entries;
  const matches = directCallMatcher(mod);
  const binder = (op: NeutralInstr | undefined) => matches(op, layout.binder);
  for (const [index, fn] of mod.functions.entries()) {
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    const { body } = fn;
    const view = sig.params.length - 1;
    const viewType = sig.params[view];
    if (viewType?.kind !== "ref_null" || viewType.typeIdx !== receiverViewType(slots)) continue;
    for (let start = 0; start + 1 < body.length; start++) {
      const op = body[start + 1];
      const base = body[start];
      if (base?.op !== "local.get" || op?.op !== "call") continue;
      const receiver = base.index;
      const copy = layout.copies.get(physicalFunctionIndex(mod, op.funcIdx));
      if (!copy) continue;
      const initial = groupResult(body, start + 2);
      if (initial?.finish?.op !== "drop") continue;
      const read = boundRead(body, initial.end, slots, binder);
      if (!read || read.receiver !== receiver || read.view !== view) continue;
      const [save, value, key, cast, diagnostic, predicate, branch] = body.slice(read.end, read.end + 7);
      if (
        save?.op !== "local.set" ||
        !local(value, save.index) ||
        key?.op !== "global.get" ||
        cast?.op !== "object.as" ||
        cast.nullable ||
        cast.type !== slots.hashedString ||
        diagnostic?.op !== "i32.const" ||
        !matches(predicate, layout.predicate) ||
        branch?.op !== "if" ||
        branch.blockType.kind !== "empty" ||
        branch.else?.length
      )
        continue;
      let pair = read.end + 7;
      const keyLocals = new Set<number>();
      while (pair < read.end + 15) {
        const literal = body[pair],
          save = body[pair + 1];
        if (literal?.op !== "global.get" || mod.globals[literal.index]?.mutable !== false || save?.op !== "local.set")
          break;
        keyLocals.add(save.index);
        pair += 2;
      }
      const [baseAgain, first, second, call] = body.slice(pair, pair + 4);
      if (!local(baseAgain, receiver) || first?.op !== "local.get" || second?.op !== "local.get" || call?.op !== "call")
        continue;
      const keys = layout.pairs.get(physicalFunctionIndex(mod, call.funcIdx));
      const last = groupResult(body, pair + 4);
      if (!keys || last?.finish?.op !== "local.set") continue;
      // Literal references may differ even when their property names alias.
      const names = [...copy, ...keys, read.key].map((k) => literalCodeUnits(mod, k, slots.hashedString)?.join(","));
      if (names.includes(undefined) || new Set(names).size !== names.length) continue;
      const destinations = [...copy, ...keys];
      const own = destinations.map(layout.ownSlot);
      if (own.length !== 4 || !own.every((slot): slot is number => slot !== undefined && slot >= 0) || read.slot < 0)
        continue;
      const stable = new Set([receiver, view, first.index, second.index]);
      const preserve = new Set([initial.save, read.cached, save.index, last.save, last.finish.index, ...keyLocals]);
      if ([...preserve].some((i) => stable.has(i))) continue;
      const original = body.slice(start, last.end);
      const suffix = body.slice(last.end);
      if (!privateSlowLocals(original, suffix, preserve, stable)) continue;

      const locals = [...fn.locals];
      const add = (name: string, type: ValType) => sig.params.length + locals.push({ name, type }) - 1;
      const owner = add("storeReceiver", nullableRef(object));
      const cursor = add("storeCursor", any);
      const previous = add("storePrevious", any);
      const cells = own.map(() => add("storeCell", nullableRef(propEntry)));
      const option = add("storeOption", any);
      const scratch = {
        value: add("storeField", any),
        map: add("storeMap", nullableRef(propMap)),
        cell: add("storeFieldCell", nullableRef(propEntry)),
        key: add("storeFieldKey", nullableRef(slots.hashedString)),
      };
      const { load, validate, proof } = storeGuards(slots, layout, types, marker, { view, receiver, owner, cells });
      const checkedCell = (slot: number, cell: number): NeutralInstr[] => [...load(slot), tee(cell), isNull, miss];
      const nested =
        read.key === layout.nestedPlan?.root
          ? nestedFalseFields(slots, layout.nestedPlan, view, read.slot, [key.index], scratch)
          : undefined;
      // The copy precedes the option read in JS. Never speculate that
      // read on an alias of the object receiving the first write.
      const optionTests = emitFalseFieldTests(slots, test, scratch, [key.index], nested ?? { distinctFrom: owner });
      const tested: NeutralInstr[] = nested
        ? [
            ...checkedNestedPredicates(mod, slots, layout.nestedPlan, view, [key.index], optionTests),
            // The live nested owner check or its active view proof already
            // matched this non-null payload to an object. Alias rejection
            // needs only identity, without another concrete subtype check.
            get(option),
            { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
            get(owner),
            equal,
            miss,
          ]
        : optionTests;
      const nonNull = (cell: number, value: number): NeutralInstr[] => [
        get(cell),
        recordGet(propEntry, PROP_ENTRY_FIELD.value),
        tee(value),
        isNull,
        miss,
      ];
      // As with boundFieldValue, a retired or accessor cell has a null
      // payload. An actual JS null must enter the original Get too.
      const readData = (slot: number, cell: number, value: number): NeutralInstr[] => [
        ...checkedCell(slot, cell),
        ...nonNull(cell, value),
      ];
      const store = (i: number, value: number): NeutralInstr[] => [
        get(cells[i]!),
        get(value),
        descriptorValueStore(mod, slots, destinations[i]),
      ];
      const loadCells = () => own.flatMap((slot, i) => [...load(slot), set(cells[i]!)]);
      const success: NeutralInstr[] = [globalGet(slots.state), n(BUILTIN_REALM_INITIALIZED), { op: "i32.ne" }, miss];
      const validateBatch: NeutralInstr[] = [
        get(view),
        isNull,
        miss,
        ...validate,
        get(view),
        ...receiverViewLength(slots),
        n(Math.max(read.slot, ...own, marker ?? 0)),
        { op: "i32.le_u" },
        miss,
        ...loadCells(),
        ...proof,
        ...nonNull(cells[0]!, cursor),
        ...readData(read.slot, scratch.cell, option),
        get(option),
        set(scratch.value),
        ...tested,
        ...nonNull(cells[2]!, previous),
      ];
      const active = layout.nestedPlan?.proof;
      // Preserve the alias check and every descriptor test on the first hit.
      // Subsequent calls can use the same validated receiver and view until a
      // write barrier retires either proof. Never cache the payload values.
      const outputs = new Set([initial.save, last.save, last.finish.index, ...keyLocals]);
      const batchMarker = marker;
      const reuse =
        nested &&
        active &&
        active.predicates.has(key.index) &&
        !active.store &&
        batchMarker !== undefined &&
        layout.storeOwner?.active &&
        batchMarker === layout.storeOwner.marker &&
        !outputs.has(read.cached) &&
        !outputs.has(save.index) &&
        privateSlowLocals(original, suffix, outputs, stable);
      if (reuse) {
        const checked = mod.globals.length;
        const slotsToRetire = new Set([...own, batchMarker]);
        let publish: NeutralInstr[] = [get(owner), { op: "global.set", index: checked }];
        // The producer may already be indexed. Replace the publication and its
        // ancestors together so later passes see the new sequence reads. A
        // miss still commits the original stores without publishing a proof.
        active.store = {
          owner: checked,
          slots: slotsToRetire,
          includeWrite(slot, consumer) {
            if (
              index === consumer ||
              slots.viewSize === undefined ||
              slot < 0 ||
              slot >= slots.viewSize ||
              slotsToRetire.has(slot)
            )
              return false;
            const source = mod.functions[index]!;
            const next: NeutralInstr[] = [
              ...checkedCell(slot, scratch.cell),
              ...maskOwnDataEntryFlags(propEntry, scratch.cell, true),
              n(flags.writable),
              { op: "i32.ne" },
              miss,
              ...publish,
            ];
            const rewrite = projectionRewriter(globalStores, (ops, child) =>
              ops === publish ? next : ops.map((op) => rewriteChildren(op, child)),
            );
            const body = rewrite(source.body);
            if (body === source.body) return false;
            mod.functions[index] = { ...source, body };
            publish = next;
            slotsToRetire.add(slot);
            return true;
          },
        };
        mod.globals.push({
          name: "checkedStoreOwner",
          type: nullableRef(object),
          mutable: true,
          init: [{ op: "object.null", type: object }],
        });
        const fast: NeutralInstr[] = [
          get(receiver),
          { op: "object.is", type: COMPARABLE_OBJECT },
          eqz,
          miss,
          get(receiver),
          { op: "object.as", type: COMPARABLE_OBJECT },
          globalGet(checked),
          equal,
          eqz,
          miss,
          get(view),
          globalGet(active.active),
          equal,
          eqz,
          miss,
          ...loadCells(),
          ...nonNull(cells[0]!, cursor),
          ...nonNull(cells[2]!, previous),
          { op: "br", depth: 1 },
        ];
        validateBatch.push(
          ...proofHit(active, view),
          { op: "if", blockType: empty, then: publish },
          { op: "br", depth: 1 },
        );
        // Either preflight reaches the shared commit, or the original range
        // handles the miss. No store or observable call precedes that choice.
        success.push({
          op: "block",
          blockType: empty,
          body: [
            { op: "block", blockType: empty, body: fast },
            { op: "block", blockType: empty, body: validateBatch },
            { op: "br", depth: 1 },
          ],
        });
      } else success.push(...validateBatch);
      success.push(...store(1, cursor), get(cursor), set(initial.save));
      if (!reuse) success.push(get(option), tee(read.cached), set(save.index));
      success.push(
        ...body.slice(read.end + 7, pair),
        ...store(2, first.index),
        ...store(3, second.index),
        get(previous),
        tee(last.save),
        last.finish,
        { op: "br", depth: 1 },
      );
      marker = undefined;
      mod.functions[index] = {
        ...fn,
        locals,
        body: [
          ...body.slice(0, start),
          { op: "block", blockType: empty, body: [{ op: "block", blockType: empty, body: success }, ...original] },
          ...suffix,
        ],
      };
      break;
    }
  }
}
