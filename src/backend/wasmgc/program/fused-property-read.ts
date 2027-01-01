// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { keepFieldEntries } from "./kept-field-entries.js";
import type { FieldOrderProfile } from "./profiled-field-order.js";
import { primitiveBaseMiss } from "./record-shadowing.js";
import { liveDataKeys } from "./live-data-keys.js";
import type { PropertyReadTrainingRequest } from "./property-read-profile.js";
import { guardsOrdinaryBase, type OwnDataReadSites, profileOwnDataReads } from "./inline-own-data-read.js";
import { isLocalAccess, rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots, TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { Packed } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";

import { fusePropertyConsumers } from "./fused-property-numbers.js";
import { type GlobalVariableSlots, readVariablesFromCells } from "./global-variable-cells.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { inlineReceiverPredicates, passReceiverArguments } from "./receiver-arguments.js";
import { combineBoundStores } from "./bound-store-regions.js";
import { passReceiverWrittenValues } from "./receiver-written-values.js";
import { specializeTypedContextCalls } from "./typed-context-calls.js";
import type { CallTargetPlan, preparedGuardedCallHeat } from "./call-target-profile.js";
import { specializeContextFields } from "./context-fields.js";
import { specializeGuardedFieldPredicates } from "./guarded-field-predicates.js";
import { groupGuardedFieldMisses } from "./grouped-field-misses.js";
import { specializeReceiverReads } from "./receiver-layout.js";
import { foldSloppyReceivers } from "./sloppy-receiver-prologue.js";
import { specializeLiteralArguments } from "./literal-string-equality.js";
import { fuseFieldTests } from "./literal-field-tests.js";
import { recordsForReads, wideRecords } from "./wide-records.js";
import { specializeCursorGuards } from "./cursor-guard-proofs.js";
import { outlineBackwardArrayScans } from "./outline-backward-array-scan.js";
import { outlineCursorSliceMisses, outlineScannerDispatchMisses } from "./outline-cursor-slice-miss.js";
import { specializeScopeScanGuards } from "./scope-scan-guards.js";
import { forwardI32SwitchCalls } from "./i32-switch-calls.js";
import { inlineProfiledMethods } from "./profiled-method-inlining.js";
import { inlineGuardedMethods, type InlinedGuardSites } from "./inline-guarded-methods.js";
import { keepUnchangedLengths } from "./array-length-writes.js";
import { shareEmptyElements, specializeArrayReads } from "./array-reads.js";
import { forwardAsciiWordValues } from "./ascii-word-values.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { localGet as local, localTee } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { codeRows, contains, LOCAL_READS, mayContain, rowsOf, seek } from "../../../wasm/physical/code-columns.js";

interface ReadSlots {
  readonly globalVariables?: GlobalVariableSlots;
  readonly probes?: readonly number[];
  readonly receiverLayout?: NativeReceiverSlots;
  readonly numbers?: NativeNumberSlots;
  readonly get: number;
}

type PropertyReadSlots = ReadSlots | (ReadSlots & { readonly guard: number; readonly normalize: number });

const slotsByTypes = new WeakMap<readonly TypeDef[], PropertyReadSlots>();
const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
/**
 * The third operand of a fused read's call, where a plain Get passes its receiver again: the passes that specialize a
 * read tell the two calls apart by it (`receiver-layout.ts`, `inline-own-data-read.ts`).
 */
const FUSED_READ: PlainInstr = { op: "i32.const", value: 0 };

/** Only the finalized presentation can supply the native contracts and private normalizer. */
export const registeredPropertyReadSlots = (types: readonly TypeDef[]) => slotsByTypes.get(types);

export function registerPropertyReadSlots(types: readonly TypeDef[], slots: PropertyReadSlots): void {
  slotsByTypes.set(types, slots);
}

export function copyPropertyReadSlots(original: readonly TypeDef[], copy: readonly TypeDef[]): void {
  const slots = slotsByTypes.get(original);
  if (slots) registerPropertyReadSlots(copy, slots);
}

export interface RecordOptions {
  readonly compactRecordParentCache?: boolean;
  readonly wideFields?: FieldOrderProfile["wideFields"];
}

function preparePropertyReads<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  original: M,
  lifted: M,
  isTraining: boolean,
  wideFields: RecordOptions["wideFields"],
  finalize: (mod: M, onNumberProjection?: (index: number) => void) => M = (mod) => mod,
) {
  const slots = slotsByTypes.get(original.types);
  const { module: folded, sloppyReceiver } = foldSloppyReceivers(lifted, slots);
  const closed =
    slots?.globalVariables && !folded.imports.length ? readVariablesFromCells(folded, slots.globalVariables) : folded;
  const withoutSites = (mod: M = closed, placeKeys?: (module: Packed<M>) => Packed<M>) =>
    ({ kind: "complete", complete: finalize(mod), placeKeys }) as const;
  if (!slots || closed.imports.length) return withoutSites();

  const entries = indexPhysicalTypes(closed.types).entries;
  const signature = (index: number) => {
    const fn = closed.functions[index];
    const type = fn && entries[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const getterType = signature(slots.get);
  if (
    getterType?.params.length !== 3 ||
    getterType.params.some((param) => param.kind !== "anyref") ||
    getterType.results.length !== 1 ||
    getterType.results[0]?.kind !== "anyref"
  )
    return withoutSites();

  const getter = closed.functions[slots.get]!;
  const [fast] = getter.body;
  // A direct Get retains its receiver and needs no normalization.
  const receiverReads = (mod: M, layout: NativeReceiverSlots | undefined, fused?: number, trackParents = false) =>
    layout && !layout.recordsOnly
      ? specializeReceiverReads(mod, layout, { get: slots.get, fused }, rewriteChildren, trackParents)
      : undefined;
  const direct = (layout: NativeReceiverSlots | undefined) => {
    const consumed =
      slots.numbers && slots.probes?.length
        ? fusePropertyConsumers(closed, slots.numbers, slots.probes, layout?.object, rewriteChildren)
        : closed;
    const receivers = receiverReads(consumed, layout);
    layout = receivers?.slots ?? layout;
    // A wide constructor keeps its layout even when every Get already carries its receiver.
    const module = receivers?.module ?? consumed;
    const recorded =
      layout?.records && fast?.op === "block" && guardsOrdinaryBase(fast, layout.object)
        ? wideRecords(module, layout, { get: slots.get }, fast, slots.numbers, false, wideFields)
        : { module, placeKeys: undefined };
    const outlined = outlineBackwardArrayScans(
      outlineCursorSliceMisses(
        specializeScopeScanGuards(
          specializeCursorGuards(recorded.module, layout, rewriteChildren),
          layout,
          receivers?.scopeLayout,
        ),
        layout?.cursor?.sliceAdvance,
      ),
      layout?.cursor?.arrayScan,
    );
    const lowered = receivers?.lowerReads(outlined) ?? outlined;
    return withoutSites(shareEmptyElements(lowered, layout?.arrays), (packed) => {
      const arrays = keepUnchangedLengths(specializeArrayReads(packed, layout, slots), layout);
      return recorded.placeKeys?.(arrays) ?? arrays;
    });
  };
  if (!("guard" in slots)) return direct(slots.receiverLayout);

  const normalizeType = signature(slots.normalize);
  if (
    normalizeType?.params.length !== 2 ||
    normalizeType.params.some((param) => param.kind !== "anyref") ||
    normalizeType.results.length !== 1 ||
    normalizeType.results[0]?.kind !== "anyref"
  )
    return withoutSites();

  const guardBody = closed.functions[slots.guard]?.body;
  const [guardInput, objectTest] = guardBody ?? [];
  if (
    guardInput?.op !== "local.get" ||
    guardInput.index !== 0 ||
    objectTest?.op !== "object.is" ||
    guardBody?.length !== 2 ||
    fast?.op !== "block"
  )
    return withoutSites();

  if (!guardsOrdinaryBase(fast, objectTest.type)) return withoutSites();

  const helper = closed.functions.length;
  const helperType = entries.length;
  let fusesReads = false;
  const isCall = directCallMatcher(closed);
  const isGlobal = (op: NeutralInstr | undefined): op is Extract<PlainInstr, { op: "global.get" }> =>
    op?.op === "global.get" && !closed.globals[op.index]?.mutable;
  const owners = isTraining ? new Set<number>() : undefined;
  const guards = seek([], closed, { calls: [slots.guard] });
  const functions = closed.functions.map((fn, functionIndex) => {
    if (!contains(fn.body, guards)) return fn;
    const reads = new Map<number, number>();
    for (const row of rowsOf(fn.body, LOCAL_READS)) {
      const index = codeRows().operand[row]!;
      reads.set(index, (reads.get(index) ?? 0) + 1);
    }
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      if (!mayContain(ops, guards)) return ops;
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
          branch.else?.length === 5 &&
          (key?.op === "local.get" || isGlobal(key)) &&
          receiver?.op === "local.get" &&
          receiver.index === op.index &&
          isCall(get, slots.get)
        ) {
          const [raw, name, normalize, store, read] = branch.else;
          if (
            raw?.op === "local.get" &&
            raw.index === op.index &&
            // The name of the read's own key, also where the key itself is in a local (`o.x += 1`).
            isGlobal(name) &&
            isCall(normalize, slots.normalize) &&
            store?.op === "local.set" &&
            read?.op === "local.get" &&
            read.index === store.index &&
            reads.get(read.index) === 1 &&
            (key.op !== "local.get" || key.index !== store.index)
          ) {
            owners?.add(functionIndex);
            fusesReads = true;
            result.push(op, key, FUSED_READ, { ...get, funcIdx: helper });
            cursor += 5;
            continue;
          }
        }
        result.push(rewriteChildren(op, rewrite));
      }
      return result;
    };
    return withBody(fn, rewrite(fn.body));
  });
  const layout =
    slots.receiverLayout && objectTest.type === slots.receiverLayout.object
      ? { ...slots.receiverLayout, sloppyReceiver }
      : undefined;
  if (!fusesReads) return direct(layout);

  // Parameter two is the mark of a fused read. Its former receiver moves to the first local.
  const shift = (ops: NeutralInstr[]): NeutralInstr[] =>
    ops.map((op) => (isLocalAccess(op) && op.index >= 2 ? { ...op, index: op.index + 1 } : rewriteChildren(op, shift)));
  const absent = primitiveBaseMiss(layout, 4 + getter.locals.length);
  functions.push({
    name: "__get_with_property_read_base",
    typeIdx: helperType,
    locals: [{ name: "originalReceiver", type: anyref }, ...getter.locals, ...absent.locals],
    body: [
      local(0),
      localTee(3),
      objectTest,
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          local(0),
          local(1),
          { op: "call", funcIdx: slots.normalize },
          { op: "local.set", index: 0 },
          ...absent.body,
        ],
      },
      // The selected base can have inherited data or prove absence up to the realm root.
      // The complete getter keeps the original receiver in local 3 for accessors.
      ...shift(getter.body),
    ],
    exported: false,
  });
  const emitted = {
    ...closed,
    functions,
    types: [...closed.types, { kind: "func", params: [anyref, anyref, i32], results: [anyref] }],
  } satisfies M;

  return { kind: "fused" as const, slots, helper, emitted, objectTest, receiverReads, layout, fast, getter, owners };
}

/** Fuse receiver selection with the live data and prototype checks of the ordinary reader. */
export function fusePropertyReads<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  original: M,
  lifted: M,
  pack: (module: M) => Packed<M>,
  populate: (module: Packed<M>) => Packed<M>,
  training?: PropertyReadTrainingRequest<Packed<M>>,
  finalize: (mod: M, onNumberProjection?: (index: number) => void) => M = (mod) => mod,
  { compactRecordParentCache = false, wideFields }: RecordOptions = {},
  targetProfile?: CallTargetPlan,
  inlineHeat?: ReturnType<typeof preparedGuardedCallHeat>,
): Packed<M> {
  const finish = (module: M, project: (module: M) => Packed<M>, sites?: OwnDataReadSites) => {
    if (!training) return project(module);
    const fingerprint = (baseline: M) => training.fingerprint(project(baseline));
    return project(profileOwnDataReads(module, { ...training, fingerprint }, sites));
  };
  const prepared = preparePropertyReads(original, lifted, !!training, wideFields, finalize);
  const fill = (
    module: Packed<M>,
    placeKeys?: (module: Packed<M>, projection?: number) => Packed<M>,
    projection?: number,
  ) => populate(placeKeys?.(module, projection) ?? module);
  if (prepared.kind === "complete")
    return finish(prepared.complete, (module) => fill(pack(module), prepared.placeKeys));
  const { slots, helper, emitted, objectTest, receiverReads, fast, getter, owners } = prepared;
  let layout: NativeReceiverSlots | undefined = prepared.layout;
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
  const receivers = receiverReads(consumed, layout, helper, compactRecordParentCache && !!layout?.records);
  layout = receivers?.slots ?? layout;
  const fused = receivers?.module ?? consumed;
  const recorded = recordsForReads(
    fused,
    layout,
    slots,
    helper,
    fast,
    slots.numbers,
    compactRecordParentCache ? receivers?.retireParents : undefined,
    wideFields,
  );
  const bound = receivers ? receivers.bindFields(recorded.module, identity) : recorded.module;
  const paired = recorded.specializeWrites ? recorded.specializeWrites(bound) : bound;
  const fieldReaders: { predicate?: number; value?: number } = {};
  const fields =
    receivers && layout?.fieldTest && !recorded.placeKeys
      ? fuseFieldTests(
          paired,
          layout,
          layout.fieldTest,
          helper,
          rewriteChildren,
          recorded.compactFields,
          (target, truth) => {
            fieldReaders[truth ? "predicate" : "value"] = target;
          },
        )
      : paired;
  let numberProjection: number | undefined;
  const readers = new Set([helper, fieldReaders.predicate, fieldReaders.value].filter((one) => one !== undefined));
  const kept = layout?.fieldTest ? keepFieldEntries(fields, layout, readers) : fields;
  const accesses = recorded.accessSites?.(kept) ?? kept;
  const complete = finalize(specializeCursorGuards(accesses, layout, rewriteChildren), (index) => {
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
        proof: receivers.argumentsLayout.nestedPlan?.proof,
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
  const folded = moved && inlineReceiverPredicates(complete, moved.direct);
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
  // Training fingerprints the same module as plain emission. Cover each
  // actual copy independently. An original that only calls its copy has no sites.
  if (owners && moved) {
    for (const [original, body] of moved.entries) if (owners.has(original)) owners.add(body);
    for (const [wrapper, body] of folded ?? []) if (owners.has(body)) owners.add(wrapper);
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
  const withSlots = recorded.specializeReads?.(complete, (target) => profiledHelpers?.add(target)) ?? complete;
  const arrayScan = layout?.cursor?.arrayScan;
  const sliceAdvance = layout?.cursor?.sliceAdvance;
  const wordDispatch = layout?.cursor?.wordDispatch;
  const projectedDispatch = wordDispatch === undefined ? undefined : moved?.cursors.get(wordDispatch);
  const projectReads = (module: M) => {
    const source = recorded.inlineSites?.(module) ?? module;
    const outlined = outlineBackwardArrayScans(
      outlineCursorSliceMisses(
        specializeScopeScanGuards(
          forwardAsciiWordValues(
            outlineScannerDispatchMisses(source, [wordDispatch, projectedDispatch]),
            moved?.wordValues,
            [projectedDispatch],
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
    const shared = shareEmptyElements(lowered, layout?.arrays);
    const switches = forwardI32SwitchCalls(pack(shared), moved?.direct, numberProjection);
    const proven = inlineHeat && (new Map() as InlinedGuardSites);
    const small = inlineGuardedMethods(switches, moved?.direct, proven, typedWrappers, inlineHeat, moved?.adapted);
    const inlined = inlineProfiledMethods(small, moved?.direct, inlineHeat, proven);
    const predicates =
      folded && identity !== undefined ? specializeLiteralArguments(inlined, folded, identity) : inlined;
    const arrays = specializeArrayReads(predicates, layout, { get: slots.get, fused: helper });
    const complete = keepUnchangedLengths(arrays, layout);
    // Place keys after matching general operations. Populate every literal table
    // before changing the descriptor shape, including for the training fingerprint.
    const filled = fill(complete, recorded.placeKeys, numberProjection);
    return layout && inlineHeat?.size ? liveDataKeys(filled, layout.propEntry, layout.hashedString) : filled;
  };
  const sites = profiledHelpers &&
    owners && {
      fast: recorded.fast,
      getter,
      helpers: profiledHelpers,
      owners,
      rewriteChildren,
    };
  return finish(withSlots, projectReads, sites);
}
