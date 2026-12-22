// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { liveDataKeys } from "./live-data-keys.js";
import type { PropertyReadTrainingRequest } from "./property-read-profile.js";
import { normalizedOwnRead, profileOwnDataReads } from "./inline-own-data-read.js";
import { isLocalAccess, walkInstructionDag, rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots, TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";

import { fusePropertyConsumers } from "./fused-property-numbers.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { passReceiverArguments } from "./receiver-arguments.js";
import { combineBoundStores } from "./bound-store-regions.js";
import { passReceiverWrittenValues } from "./receiver-written-values.js";
import { specializeTypedContextCalls } from "./typed-context-calls.js";
import type { CallTargetPlan, preparedGuardedCallHeat } from "./call-target-profile.js";
import { specializeContextFields } from "./context-fields.js";
import { specializeGuardedFieldPredicates } from "./guarded-field-predicates.js";
import { groupGuardedFieldMisses } from "./grouped-field-misses.js";
import { specializeReceiverReads } from "./receiver-layout.js";
import { fuseFieldTests } from "./literal-field-tests.js";
import { compactRecords } from "./compact-records.js";
import { specializeCursorGuards } from "./cursor-guard-proofs.js";
import { outlineBackwardArrayScans } from "./outline-backward-array-scan.js";
import { outlineCursorSliceMisses, outlineScannerDispatchMisses } from "./outline-cursor-slice-miss.js";
import { specializeScopeScanGuards } from "./scope-scan-guards.js";
import { forwardI32SwitchCalls } from "./i32-switch-calls.js";
import { outlineBuiltinArms } from "./cold-branches.js";
import { inlineProfiledMethods } from "./profiled-method-inlining.js";
import { inlineGuardedMethods, type InlinedGuardSite } from "./inline-guarded-methods.js";
import { stackTail } from "./packed-arrays.js";
import { specializeArrayMethodReads } from "./array-method-reads.js";
import { inlineGuardedArrayTails } from "./inline-array-tail.js";
import { forwardAsciiWordValues } from "./ascii-word-values.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

interface ReadSlots {
  readonly probes?: readonly number[];
  readonly receiverLayout?: NativeReceiverSlots;
  readonly numbers?: NativeNumberSlots;
  readonly get: number;
}

type PropertyReadSlots = ReadSlots | (ReadSlots & { readonly guard: number; readonly normalize: number });

const slotsByTypes = new WeakMap<readonly TypeDef[], PropertyReadSlots>();
const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const local = (index: number): PlainInstr => ({ op: "local.get", index });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const constant = (value: number): PlainInstr => ({ op: "i32.const", value });

/** Only the finalized presentation can supply the native contracts and private normalizer. */
export function registerPropertyReadSlots(types: readonly TypeDef[], slots: PropertyReadSlots): void {
  slotsByTypes.set(types, slots);
}

export function copyPropertyReadSlots(original: readonly TypeDef[], copy: readonly TypeDef[]): void {
  const slots = slotsByTypes.get(original);
  if (slots) registerPropertyReadSlots(copy, slots);
}

function preparePropertyReads<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  original: M,
  closed: M,
  training?: PropertyReadTrainingRequest<M>,
  finalize: (mod: M, onNumberProjection?: (index: number) => void) => M = (mod) => mod,
) {
  const withoutSites = (mod: M = closed) => {
    const complete = finalize(mod);
    return training ? profileOwnDataReads(complete, training) : complete;
  };
  const slots = slotsByTypes.get(original.types);
  if (!slots || closed.imports.length) return { kind: "complete", complete: withoutSites() } as const;

  const entries = indexPhysicalTypes(closed.types).entries;
  const signature = (index: number) => {
    const fn = closed.functions[index];
    const type = fn && entries[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const getter = closed.functions[slots.get]!;
  const getterType = signature(slots.get);
  if (
    getterType?.params.length !== 3 ||
    getterType.params.some((param) => param.kind !== "anyref") ||
    getterType.results.length !== 1 ||
    getterType.results[0]?.kind !== "anyref"
  )
    return { kind: "complete", complete: withoutSites() } as const;

  // A direct Get retains its receiver and needs no normalization or diagnostic table.
  const receiverReads = (mod: M, layout: NativeReceiverSlots | undefined, fused?: number, trackParents = false) =>
    layout && !layout.recordsOnly
      ? specializeReceiverReads(mod, layout, { get: slots.get, fused }, rewriteChildren, trackParents)
      : undefined;
  const direct = (layout: NativeReceiverSlots | undefined) => {
    const consumed =
      slots.numbers && slots.probes?.length
        ? fusePropertyConsumers(closed, slots.numbers, slots.probes, layout?.object, rewriteChildren)
        : closed;
    const receivers = receiverReads(consumed, layout, undefined, !!layout?.arrayPush);
    layout = receivers?.slots ?? layout;
    const outlined = outlineBackwardArrayScans(
      outlineCursorSliceMisses(
        specializeScopeScanGuards(
          specializeCursorGuards(receivers?.module ?? consumed, layout, rewriteChildren),
          layout,
          receivers?.scopeLayout,
        ),
        layout?.cursor?.sliceAdvance,
      ),
      layout?.cursor?.arrayScan,
    );
    return withoutSites(receivers?.lowerReads(outlined) ?? outlined);
  };
  if (!("guard" in slots)) return { kind: "complete", complete: direct(slots.receiverLayout) } as const;

  const normalizeType = signature(slots.normalize);
  const message = normalizeType?.params[1];
  const otherMessage = normalizeType?.params[2];
  if (
    normalizeType?.params.length !== 3 ||
    normalizeType.params[0]?.kind !== "anyref" ||
    normalizeType.results.length !== 1 ||
    normalizeType.results[0]?.kind !== "anyref" ||
    message?.kind !== "ref_null" ||
    otherMessage?.kind !== "ref_null" ||
    message.typeIdx !== otherMessage.typeIdx
  )
    return { kind: "complete", complete: withoutSites() } as const;

  const [fast, ...slow] = getter.body;
  const guardBody = closed.functions[slots.guard]?.body;
  const [guardInput, objectTest] = guardBody ?? [];
  if (
    guardInput?.op !== "local.get" ||
    guardInput.index !== 0 ||
    objectTest?.op !== "object.is" ||
    guardBody?.length !== 2 ||
    fast?.op !== "block"
  )
    return { kind: "complete", complete: withoutSites() } as const;

  // The hinted read exits its block before looking at properties unless its input is ordinary.
  const [, , , realmMiss, base, stash, test, invert, objectMiss] = fast.body;
  if (
    realmMiss?.op !== "br_if" ||
    realmMiss.depth !== 0 ||
    base?.op !== "local.get" ||
    base.index !== 0 ||
    stash?.op !== "local.tee" ||
    test?.op !== "object.is" ||
    test.type !== objectTest.type ||
    invert?.op !== "i32.eqz" ||
    objectMiss?.op !== "br_if" ||
    objectMiss.depth !== 0
  )
    return { kind: "complete", complete: withoutSites() } as const;

  let fastUsesReceiver = false;
  walkInstructionDag<NeutralInstr>([fast], (op) => {
    if (isLocalAccess(op) && op.index === 2) fastUsesReceiver = true;
  });
  if (fastUsesReceiver) return { kind: "complete", complete: withoutSites() } as const;

  const helper = closed.functions.length;
  const tableType = entries.length;
  const table = closed.globals.length;
  const diagnosticSlots: NeutralInstr[] = [];
  const pairs = new Map<number, Map<number, number>>();
  const isCall = directCallMatcher(closed);
  const isGlobal = (op: NeutralInstr | undefined) => op?.op === "global.get" && !closed.globals[op.index]?.mutable;
  const diagnosticSlot = (undefinedMessage: number, nullMessage: number) => {
    let second = pairs.get(undefinedMessage);
    if (!second) pairs.set(undefinedMessage, (second = new Map()));
    const existing = second.get(nullMessage);
    if (existing !== undefined) return existing;
    const index = diagnosticSlots.length;
    second.set(nullMessage, index);
    diagnosticSlots.push(global(undefinedMessage), global(nullMessage));
    return index;
  };
  const owners = training && new Set<number>();
  const functions = closed.functions.map((fn, functionIndex) => {
    const reads = new Map<number, number>();
    let containsGuard = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "local.get") reads.set(op.index, (reads.get(op.index) ?? 0) + 1);
      if (isCall(op, slots.guard)) containsGuard = true;
    });
    if (!containsGuard) return fn;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const existing = memo.get(ops);
      if (existing) return existing;
      const result: NeutralInstr[] = [];
      memo.set(ops, result);
      for (let cursor = 0; cursor < ops.length; cursor++) {
        const op = ops[cursor]!;
        const guard = ops[cursor + 1];
        const branch = ops[cursor + 2];
        const key = ops[cursor + 3];
        const receiver = ops[cursor + 4];
        const get = ops[cursor + 5];
        if (
          op.op === "local.get" &&
          isCall(guard, slots.guard) &&
          branch?.op === "if" &&
          branch.blockType.kind === "val" &&
          branch.blockType.type.kind === "anyref" &&
          branch.then.length === 1 &&
          branch.then[0]?.op === "local.get" &&
          branch.then[0].index === op.index &&
          branch.else?.length === 6 &&
          (key?.op === "local.get" || isGlobal(key)) &&
          receiver?.op === "local.get" &&
          receiver.index === op.index &&
          isCall(get, slots.get)
        ) {
          const [raw, undef, nil, normalize, store, read] = branch.else;
          if (
            raw?.op === "local.get" &&
            raw.index === op.index &&
            undef?.op === "global.get" &&
            isGlobal(undef) &&
            nil?.op === "global.get" &&
            isGlobal(nil) &&
            isCall(normalize, slots.normalize) &&
            store?.op === "local.set" &&
            read?.op === "local.get" &&
            read.index === store.index &&
            reads.get(read.index) === 1 &&
            (key?.op !== "local.get" || key.index !== store.index) &&
            diagnosticSlots.length < 4096
          ) {
            owners?.add(functionIndex);
            const index = diagnosticSlot(undef.index, nil.index);
            result.push(op, key!, constant(index), { ...get, funcIdx: helper });
            cursor += 5;
            continue;
          }
        }
        result.push(rewriteChildren(op, rewrite));
      }
      return result;
    };
    return { ...fn, body: rewrite(fn.body) };
  });
  const layout =
    slots.receiverLayout && objectTest.type === slots.receiverLayout.object ? slots.receiverLayout : undefined;
  if (!diagnosticSlots.length) return { kind: "complete", complete: direct(layout) } as const;

  // Parameter two carries the diagnostic index. Its former receiver moves to the first local.
  const shift = (ops: NeutralInstr[]): NeutralInstr[] =>
    ops.map((op) => (isLocalAccess(op) && op.index >= 2 ? { ...op, index: op.index + 1 } : rewriteChildren(op, shift)));
  const readMessage = (offset: number): NeutralInstr[] => [
    global(table),
    local(2),
    ...(offset ? [constant(offset), { op: "i32.add" } as const] : []),
    { op: "sequence.get", type: tableType },
  ];
  functions.push({
    name: "__get_with_property_read_base",
    typeIdx: tableType + 1,
    locals: [{ name: "originalReceiver", type: anyref }, ...getter.locals],
    body: [
      ...shift([fast]),
      local(0),
      { op: "local.set", index: 3 },
      local(0),
      objectTest,
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          local(0),
          ...readMessage(0),
          ...readMessage(1),
          { op: "call", funcIdx: slots.normalize },
          { op: "local.set", index: 0 },
          // The selected base can now have an own data hit. Keep the receiver in local 3.
          ...shift(normalizedOwnRead(fast, getter)),
        ],
      },
      ...shift(slow),
    ],
    exported: false,
  });
  const emitted = {
    ...closed,
    functions,
    types: [
      ...closed.types,
      { kind: "array", name: "PropertyReadMessages", element: message, mutable: false },
      { kind: "func", params: [anyref, anyref, i32], results: [anyref] },
    ],
    globals: [
      ...closed.globals,
      {
        name: "propertyReadMessages",
        type: { kind: "ref", typeIdx: tableType },
        mutable: false,
        init: [...diagnosticSlots, { op: "sequence.new_fixed", type: tableType, length: diagnosticSlots.length }],
      },
    ],
  } satisfies M;

  return { kind: "fused" as const, slots, helper, emitted, objectTest, receiverReads, layout, fast, getter, owners };
}

/** Move the source read's receiver selection behind the ordinary data-descriptor fast path. */
export function fusePropertyReads<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  original: M,
  closed: M,
  training?: PropertyReadTrainingRequest<M>,
  finalize: (mod: M, onNumberProjection?: (index: number) => void) => M = (mod) => mod,
  compactRecordParentCache = false,
  targetProfile?: CallTargetPlan,
  inlineHeat?: ReturnType<typeof preparedGuardedCallHeat>,
): M {
  const prepared = preparePropertyReads(original, closed, training, finalize);
  if (prepared.kind === "complete") return prepared.complete;
  const { slots, helper, emitted, objectTest, receiverReads, fast, getter, owners } = prepared;
  let { layout } = prepared;
  const getters = [slots.get, helper, ...(slots.probes ?? [])];
  let identity: number | undefined;
  let builtinIdentity: number | undefined;
  const consumed = slots.numbers
    ? fusePropertyConsumers(
        emitted,
        slots.numbers,
        getters,
        objectTest.type,
        rewriteChildren,
        (index) => {
          identity = index;
        },
        (index) => {
          builtinIdentity = index;
        },
      )
    : emitted;
  // Fingerprint the actual uninstrumented module. Only the remaining original
  // owners contribute profiling sites, never the appended layout helpers.
  const receivers = receiverReads(
    consumed,
    layout,
    helper,
    (compactRecordParentCache && !!layout?.records) || !!layout?.arrayPush,
  );
  layout = receivers?.slots ?? layout;
  const fused = receivers?.module ?? consumed;
  const result = layout?.records
    ? compactRecords(
        fused,
        layout,
        slots.get,
        helper,
        fast,
        rewriteChildren,
        compactRecordParentCache ? receivers?.retireParents : undefined,
        slots.numbers?.boxNumber,
      )
    : {
        module: fused,
        fast,
        compactFields: undefined,
        specializeWrites: undefined,
        specializeReads: undefined,
        inlineSites: undefined,
      };
  const bound = receivers ? receivers.bindFields(result.module, identity) : result.module;
  const paired = result.specializeWrites ? result.specializeWrites(bound) : bound;
  const fieldReaders: { predicate?: number; value?: number } = {};
  const fields =
    receivers && layout?.fieldTest
      ? fuseFieldTests(
          paired,
          layout,
          layout.fieldTest,
          helper,
          rewriteChildren,
          result.compactFields,
          (target, truth) => {
            fieldReaders[truth ? "predicate" : "value"] = target;
          },
        )
      : paired;
  let numberProjection: number | undefined;
  const complete = finalize(specializeCursorGuards(fields, layout, rewriteChildren), (index) => {
    numberProjection = index;
  });
  const moved = receivers && passReceiverArguments(complete, receivers.argumentsLayout);
  const readPairs = owners && new Map<number, number>();
  // These private bridges can acquire more parameters after projection.
  // Keep the emitted wrapper and entry identities, not a mutable call offset.
  const typedWrappers = inlineHeat?.size ? new Map<number, number>() : undefined;
  if (typedWrappers)
    for (const { chain } of moved?.wordValues ?? []) {
      const [first, middle, second, leaf] = chain;
      if (first !== undefined && middle !== undefined) typedWrappers.set(first, middle);
      if (second !== undefined && leaf !== undefined) typedWrappers.set(second, leaf);
    }
  const written =
    moved &&
    layout &&
    receivers &&
    passReceiverWrittenValues(
      complete,
      layout,
      receivers.binder,
      receivers.replacementGroups,
      moved.direct,
      readPairs && ((entry, target) => readPairs.set(entry, target)),
      inlineHeat,
      typedWrappers,
      moved.pairTransfers,
    );
  if (moved && layout && receivers && fieldReaders.predicate !== undefined)
    combineBoundStores(complete, layout, {
      ...receivers.argumentsLayout,
      copies: receivers.copyGroups,
      pairs: receivers.replacementGroups,
      ownSlot: receivers.ownSlot,
      binder: receivers.binder,
      predicate: fieldReaders.predicate,
    });
  const context = complete.invocationContext?.sourceMethods;
  if ((written?.size || targetProfile) && context && builtinIdentity !== undefined) {
    const typed = specializeTypedContextCalls(
      complete,
      context,
      builtinIdentity,
      written?.values() ?? [],
      targetProfile,
      targetProfile ? moved?.profiledCalls(written) : undefined,
    );
    if (typed && written?.size && receivers && layout?.fieldTest && identity !== undefined)
      specializeContextFields(complete, written.values(), {
        slots: layout,
        readers: fieldReaders,
        fused: helper,
        identity,
        undefinedGlobal: context.undefinedGlobal,
        closure: typed.carrier,
        ownSlot: receivers.ownSlot,
        ...receivers.contextFields,
      });
  }
  const boolean = complete.invocationContext?.booleanDemand;
  const moduleBinder = receivers?.contextFields.moduleBinder;
  const recoverFields =
    moved && layout && receivers && identity !== undefined && boolean && moduleBinder !== undefined
      ? groupGuardedFieldMisses(
          complete,
          layout,
          receivers.binder,
          moduleBinder,
          identity,
          boolean,
          moved.direct,
          inlineHeat,
          moved.pairTransfers,
        )
      : undefined;
  const fieldPredicates =
    moved && layout && receivers && identity !== undefined
      ? specializeGuardedFieldPredicates(
          complete,
          layout,
          receivers.binder,
          identity,
          moved.direct,
          inlineHeat,
          builtinIdentity,
          moved.pairTransfers,
        )
      : undefined;
  recoverFields?.(fieldPredicates ?? []);
  // Training fingerprints the same module as plain emission. Move the
  // original sites off adapters, then cover each actual copy independently.
  if (owners && moved) {
    for (const [original, body] of moved.entries) if (owners.delete(original)) owners.add(body);
    for (const [wrapper, body] of moved.inlined) if (owners.has(body)) owners.add(wrapper);
    if (written) for (const [original, body] of written) if (owners.delete(original)) owners.add(body);
    if (readPairs) for (const [original, body] of readPairs) if (owners.delete(original)) owners.add(body);
    if (fieldPredicates)
      for (const { original, wrapper, hit } of fieldPredicates) {
        if (owners.has(original)) {
          owners.add(wrapper);
          owners.add(hit);
        }
      }
  }
  const profiledHelpers = training && new Set([helper]);
  const withSlots = result.specializeReads?.(complete, (target) => profiledHelpers?.add(target)) ?? complete;
  const arrayScan = layout?.cursor?.arrayScan;
  const sliceAdvance = layout?.cursor?.sliceAdvance;
  const arrayTail = layout?.cursor?.arrayTail;
  const wordDispatch = layout?.cursor?.wordDispatch;
  const projectedDispatch = wordDispatch === undefined ? undefined : moved?.cursors.get(wordDispatch);
  const inlineSites = (module: M) => {
    let checkedDispatch: number | undefined;
    const source = result.inlineSites?.(module) ?? module;
    const tails = inlineGuardedArrayTails(
      source,
      layout,
      receivers?.tailLayout && { ...receivers.tailLayout, packed: result.compactFields?.layout.packed },
      moved?.direct,
      arrayTail === undefined ? undefined : moved?.cursors.get(arrayTail),
      projectedDispatch,
      (target) => {
        checkedDispatch = target;
      },
      inlineHeat,
      moved && receivers
        ? { misses: receivers.argumentsLayout.misses, prove: () => moved.receiverPairs(source) }
        : undefined,
    );
    const outlined = outlineBackwardArrayScans(
      outlineCursorSliceMisses(
        specializeScopeScanGuards(
          forwardAsciiWordValues(
            outlineScannerDispatchMisses(tails, [wordDispatch, projectedDispatch, checkedDispatch]),
            moved?.wordValues,
            [projectedDispatch, checkedDispatch],
            layout,
          ),
          layout,
          receivers?.scopeLayout,
          arrayScan === undefined ? undefined : moved?.cursors.get(arrayScan),
        ),
        sliceAdvance,
        sliceAdvance === undefined ? undefined : moved?.cursors.get(sliceAdvance),
      ),
      arrayScan,
      arrayScan === undefined ? undefined : moved?.cursors.get(arrayScan),
    );
    const lowered = receivers?.lowerReads(outlined, fieldReaders) ?? outlined;
    const switches = forwardI32SwitchCalls(lowered, moved?.direct, numberProjection);
    const proven = inlineHeat && new WeakMap<NeutralInstr, InlinedGuardSite>();
    const small = inlineGuardedMethods(switches, moved?.direct, proven, typedWrappers, inlineHeat);
    const inlined = inlineProfiledMethods(small, moved?.direct, inlineHeat, proven);
    const resultArray = specializeArrayMethodReads(
      outlineBuiltinArms(inlined, builtinIdentity),
      layout,
      helper,
      slots.get,
      result.compactFields?.layout.packed?.type,
    );
    const p = result.compactFields?.layout.packed;
    if (!layout || arrayTail === undefined || !p) return resultArray;
    const functions = [...resultArray.functions];
    const tailBody = moved?.cursors.get(arrayTail) ?? arrayTail;
    functions[tailBody] = stackTail(functions[tailBody]!, layout, p);
    return { ...resultArray, functions };
  };
  const projectKeys = (m: M) =>
    layout && inlineHeat?.size ? liveDataKeys(inlineSites(m), layout.propEntry, layout.hashedString) : inlineSites(m);
  if (!training) return projectKeys(withSlots);
  const profiled = profileOwnDataReads(
    withSlots,
    { ...training, fingerprint: (baseline) => training.fingerprint(projectKeys(baseline)) },
    { fast: result.fast, getter, helpers: profiledHelpers!, owners: owners!, rewriteChildren },
  );
  return projectKeys(profiled);
}
