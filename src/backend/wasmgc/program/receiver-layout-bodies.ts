// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { DenseArrayTypes } from "../../../runtime/wasmgc/values/dense-array-bodies.js";
import type { ArrayReadSlots } from "../resources/native-realm-arrays.js";
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  globalGet,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { projectionRewriter } from "./closed-projection.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { ModuleFieldStorage } from "./module-field-storage.js";
import { sameObject } from "./receiver-paths.js";
import { seek } from "../../../wasm/physical/code-columns.js";

export interface ReceiverReadTargets {
  readonly get: number;
  readonly fused?: number;
}

/** What the list of a compact record's fields can hold. */
export type RecordField = "keys" | "values";

/** The operations of the realm that know an object with fixed fields, as far as the program holds them. */
export interface RecordOperations {
  /** What makes the new object of a constructor. */
  readonly create?: number;
  readonly set?: number;
  /** What JSON.parse makes its objects with, and how each gets a property. */
  readonly parser?: { readonly create: number; readonly define: number; readonly readObjectPrototype: number };
  /** What JSON.stringify writes an object with (`json-plain-bodies.ts`), and the type of the names it quotes. */
  readonly jsonWriter?: Readonly<
    Record<"object" | "readObjectPrototype" | "nameType" | "quotedKey" | "memberName" | "memberValue" | "close", number>
  >;
  readonly construction?: {
    readonly constructible: number;
    readonly closureLayout?: number;
    readonly isOrdinary?: number;
    /** Also holds for an ordinary object that is linked to a proxy. */
    readonly isProxy?: number;
    readonly isFunction: number;
    readonly isUndefined: number;
    readonly primitive: ReadonlySet<number>;
  };
  readonly copy?: number;
  readonly copyFour?: number;
  readonly replace?: number;
  readonly fieldRead?: number;
  readonly ownWrite?: number;
  /** [[DefineOwnProperty]] of a data property, whose attributes are the last operand. */
  readonly define?: number;
  readonly undefinedGlobal: number;
}

/** The same in a program with constructors. */
export interface ConstructorRecords extends RecordOperations {
  readonly create: number;
  readonly set: number;
  /** The initializer of object literals of three fields, where the program holds one. */
  readonly fresh?: number;
  /** What makes a new closure a source function object. */
  readonly initFunctions: readonly number[];
  readonly prototypeKey: number;
  /** The function objects of source closures. `match` answers `source` for exactly these. */
  readonly closure?: { readonly root: number; readonly match: number; readonly source: number };
  /** What answers the elements of a list of keys or values (`plain-own-lists.ts`). */
  readonly ownElements: Readonly<Partial<Record<RecordField, number>>>;
  readonly objectPrototype?: number;
}

export interface NativeReceiverSlots {
  readonly records?: ConstructorRecords;
  readonly recordOperations?: RecordOperations;
  readonly recordsOnly?: boolean;
  /** Present for collection storage. Weak collections have no size reader. */
  readonly collectionSizes?: readonly { readonly type: number; readonly singleton: number; readonly read: number }[];
  /** (#9045) The places that make instances of sealed constructors, which are no records. */
  readonly sealedAllocations?: number;
  readonly cursor?: {
    readonly functions: readonly number[];
    readonly wordDispatch?: number;
    readonly arrayScan?: number;
    readonly scopeGuard?: number;
    readonly scopeField?: number;
    readonly scopeNameEqual?: number;
    readonly sliceAdvance?: number;
    readonly wordEntry?: number;
    readonly methodBag?: number;
    /** (#8480) The field of the method bag that holds the method's identity. */
    readonly firstSlot: number;
    readonly initAscii?: number;
    readonly initFunctions: readonly number[];
    readonly sameValue: number;
  };
  readonly hintedLookups?: readonly number[];
  readonly fieldTest?: {
    readonly truth: number;
    readonly boolean: number;
    readonly falseGlobal?: number;
    readonly undefinedTest?: number;
    readonly isNumber?: number;
  };
  readonly getter?: {
    readonly call: number;
    readonly match: number;
    readonly source: number;
  };
  readonly createWithPrototype: number;
  readonly findOwn: number;
  readonly symbolKey?: { readonly type: number; readonly hash: number };
  readonly receiver?: number;
  /** The receiver of sloppy code (`sloppy-receiver-prologue.ts`), if the module holds any. */
  readonly sloppyReceiver?: number;
  readonly state: number;
  readonly initialize: number;
  readonly object: number;
  readonly propMap: number;
  readonly viewMap?: number;
  readonly viewSize?: number;
  readonly propEntry: number;
  readonly hashedString: number;
  readonly stringWrapper?: number;
  readonly insert: number;
  readonly grow: number;
  /** (#10000) The copy of a whole table onto an object that has no property yet. */
  readonly copyOwn?: number;
  /** Object.assign gathers entries in a fresh sequence of the property map type. */
  readonly assignOwn?: number;
  readonly initializers: readonly number[];
  readonly arrays?: ArrayReadSlots & {
    readonly dense: DenseArrayTypes;
    readonly tail?: number;
    readonly boxNumber?: number;
  };
  readonly sourceCallProbe?: {
    readonly probe: number;
    readonly initFunction: number;
    /** (#8327) The bag that keeps a function's text, where `initFunction` makes it. */
    readonly sourceBag?: number;
    readonly createNull: number;
    readonly callKey: number;
  };
  readonly descriptorWriters?: {
    readonly data: number;
    readonly accessor: number;
    readonly delete: number;
  };
}

/**
 * Whether the function gives an object another table without detaching an entry that something can still refer to: `grow`
 * moves the same entries, and `copyOwn` changes only an object that never had one.
 */
export const mayReplaceTable = ({ grow, copyOwn }: Pick<NativeReceiverSlots, "grow" | "copyOwn">, index: number) =>
  index === grow || index === copyOwn;

export const receiverViewType = (slots: Pick<NativeReceiverSlots, "propMap" | "viewMap">) =>
  slots.viewMap ?? slots.propMap;

export const receiverViewLength = (slots: NativeReceiverSlots): NeutralInstr[] =>
  slots.viewSize === undefined
    ? [{ op: "sequence.length" }]
    : [{ op: "object.non_null" }, { op: "drop" }, n(slots.viewSize)];

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const unavailable = flags.accessor | flags.tombstone;

// Only large prototypes justify displacing compact records or enabling layout code in a small program.
export const MIN_PROTOTYPE_SIZE = 128;

// A secondary receiver can share its view across methods even on a shorter prototype.
// Apply this cost hint only at the ordinary factory, after compact allocation had its chance.
// Root prototypes (including Object.prototype) would also admit unrelated object literals.
const MIN_SECONDARY_PROTOTYPE_SIZE = 8;

function promoteReceiver(
  original: WasmFunction<NeutralInstr>,
  slots: NativeReceiverSlots,
  subtype: number,
  table: NeutralInstr[],
): WasmFunction<NeutralInstr> {
  const { object, state, initialize, createWithPrototype } = slots;
  const threshold: NeutralInstr[] = [n(MIN_PROTOTYPE_SIZE)];
  if (slots.records?.construction)
    threshold.push(
      n(MIN_SECONDARY_PROTOTYPE_SIZE),
      get(0),
      recordGet(object, OBJECT_FIELD.proto),
      { op: "object.is_null" },
      { op: "select" },
    );
  const make: NeutralInstr = {
    op: "record.new",
    type: subtype,
    factory: { object, state, initialize, createWithPrototype, record: subtype, view: receiverViewType(slots) },
  };
  // Both paths use the native constructor's exact field initializers, evaluated once on the selected path.
  return {
    ...original,
    body: [
      get(0),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty([
        get(0),
        recordGet(object, OBJECT_FIELD.count),
        ...threshold,
        { op: "i32.ge_u" },
        ifEmpty([...original.body.slice(0, -1), ...table, make, { op: "return" }]),
      ]),
      ...original.body,
    ],
  };
}

/** Only a tombstone (including the empty sentinel) requires a new lookup. A live
 * binding may have changed kind or getter since its last use. Read it again on every
 * miss and publish a new binding before invoking any JS, never after re-entry. */
function resolveEntry(
  slots: NativeReceiverSlots,
  at: { owner: number; entry: number; parent: number; closure: number },
  layout: NeutralInstr[],
  identityOnly: NeutralInstr[],
  ownOnly: boolean,
): NeutralInstr[] {
  const { object, propEntry, stringWrapper } = slots;
  const propMap = ownOnly ? slots.propMap : receiverViewType(slots);
  const getter = ownOnly ? undefined : slots.getter;
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  // With a getter dispatcher the lookup is inside the tombstone check.
  const parentMiss: NeutralInstr = { op: "br_if", depth: getter ? 2 : 1 };
  const find: NeutralInstr[] = [
    get(1),
    { op: "call", funcIdx: slots.findOwn },
    tee(at.entry),
    { op: "object.is_null" },
  ];
  const resolve: NeutralInstr[] = [
    get(at.owner),
    ...find,
    ownOnly
      ? miss
      : ifEmpty([
          get(at.owner),
          recordGet(object, OBJECT_FIELD.proto),
          tee(at.parent),
          { op: "object.is_null" },
          parentMiss,
          ...(stringWrapper === undefined
            ? []
            : [get(at.parent), { op: "object.is", type: stringWrapper } as const, parentMiss]),
          get(at.parent),
          ...identityOnly,
          parentMiss,
          get(at.parent),
          ...find,
          parentMiss,
        ]),
    ...(getter ? [] : [...maskOwnDataEntryFlags(propEntry, at.entry), miss]),
    ...layout,
    get(3),
    get(at.entry),
    // Both own and parent misses have exited before publishing the entry.
    ...(ownOnly ? [] : ([{ op: "object.non_null" }] satisfies NeutralInstr[])),
    { op: "sequence.set", type: propMap },
  ];
  if (!getter) return resolve;
  return [
    ...layout,
    get(3),
    { op: "sequence.get", type: propMap },
    tee(at.entry),
    recordGet(propEntry, PROP_ENTRY_FIELD.flags),
    n(flags.tombstone),
    { op: "i32.and" },
    ifEmpty(resolve),
    get(at.entry),
    recordGet(propEntry, PROP_ENTRY_FIELD.flags),
    n(flags.accessor),
    { op: "i32.and" },
    ifEmpty([
      // As in buildAccessorCall, authenticate the *current* source closure.
      // Builtins and absent getters continue through ordinary Get.
      get(at.entry),
      recordGet(propEntry, PROP_ENTRY_FIELD.get),
      tee(at.closure),
      { op: "call", funcIdx: getter.match },
      n(getter.source),
      { op: "i32.ne" },
      { op: "br_if", depth: 1 },
      get(0),
      get(at.closure),
      { op: "call", funcIdx: getter.call },
      { op: "return" },
    ]),
  ];
}

/** Resolve at most one prototype edge. The native own probes never invoke accessors or run JS. */
function bindLayout(
  slots: NativeReceiverSlots,
  typeIdx: number,
  subtype: number,
  slot: number,
  targets: ReceiverReadTargets,
  moduleFields?: number,
): WasmFunction<NeutralInstr> {
  const { object, propEntry } = slots;
  const ownerType = moduleFields === undefined ? subtype : object;
  const { at, locals } = localSlotTable(4, {
    owner: { name: "owner", type: nullableRef(ownerType) },
    entry: { name: "entry", type: nullableRef(propEntry) },
    parent: { name: "parent", type: nullableRef(object) },
    closure: { name: "getter", type: anyref },
  });
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const identityOnly: NeutralInstr[] = [
    recordGet(object, OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
  ];
  const layout = moduleFields === undefined ? [get(at.owner), recordGet(subtype, slot)] : [globalGet(moduleFields)];
  return {
    name:
      moduleFields !== undefined
        ? "__bind_module_field"
        : targets.fused === undefined
          ? "__bind_direct_layout"
          : "__bind_layout",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          get(0),
          { op: "object.is", type: ownerType },
          { op: "i32.eqz" },
          miss,
          globalGet(slots.state),
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(0),
          { op: "object.as", type: ownerType },
          tee(at.owner),
          ...identityOnly,
          miss,
          // Module fields are own-only. Avoid forcing a lazy record into ordinary storage.
          ...(moduleFields === undefined
            ? []
            : [get(at.owner), recordGet(object, OBJECT_FIELD.props), { op: "object.is_null" } as const, miss]),
          ...resolveEntry(slots, at, layout, identityOnly, moduleFields !== undefined),
          get(at.entry),
          recordGet(propEntry, PROP_ENTRY_FIELD.value),
          { op: "return" },
        ],
      },
      // Forward the original third operand, either the actual receiver or the diagnostic index.
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: targets.fused ?? targets.get },
    ],
  };
}

// The unresolved sentinel, retired slots and accessors have a null payload.
// Only a non-null result proves data without invoking the binder.
export function boundFieldValue(slots: NativeReceiverSlots, layout: NeutralInstr, index: number): NeutralInstr[] {
  return [
    layout,
    n(index),
    { op: "sequence.get", type: layout.op === "global.get" ? slots.propMap : receiverViewType(slots) },
    recordGet(slots.propEntry, PROP_ENTRY_FIELD.value),
  ];
}

/** Lower only the exact bound reads remaining after consumers have used their
 * explicit hit and miss arms. A non-null branch delivers the payload itself;
 * the null fallthrough retains the evaluated access's original binder inputs. */
export function lowerBoundFieldReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: Pick<NativeReceiverSlots, "propEntry" | "propMap" | "viewMap">,
  binders: ReadonlySet<number>,
  identity?: { helper: number; object: number },
  fields?: ModuleFieldStorage,
): M {
  if (!binders.size) return mod;
  const bindings = seek([], mod, { calls: binders });
  const lower = (leftLocal: () => number | undefined) =>
    projectionRewriter(bindings, (current, child) => {
      const out: NeutralInstr[] = [];
      for (let i = 0; i < current.length; i++) {
        const op = current[i]!;
        if (op.op === "if" && op.blockType.kind === "val" && op.blockType.type.kind === "anyref") {
          const [view, slot, map, cell, save, nil] = current.slice(i - 6, i);
          const hit = op.else?.[0];
          const [base, key, third, boundSlot, bind] = op.then;
          if (
            (view?.op === "local.get" || view?.op === "global.get") &&
            slot?.op === "i32.const" &&
            map?.op === "sequence.get" &&
            map.type === (view.op === "global.get" ? slots.propMap : receiverViewType(slots)) &&
            cell?.op === "record.get" &&
            cell.type === slots.propEntry &&
            cell.field === PROP_ENTRY_FIELD.value &&
            save?.op === "local.tee" &&
            nil?.op === "object.is_null" &&
            op.else?.length === 1 &&
            hit?.op === "local.get" &&
            hit.index === save.index &&
            op.then.length === 5 &&
            (base?.op === "local.get" || base?.op === "global.get") &&
            key?.op === "global.get" &&
            (third?.op === "i32.const" || third?.op === "local.get") &&
            boundSlot?.op === "i32.const" &&
            boundSlot.value === slot.value &&
            bind?.op === "call" &&
            binders.has(physicalFunctionIndex(mod, bind.funcIdx))
          ) {
            const read: NeutralInstr = {
              op: "block",
              blockType: op.blockType,
              body: [view, slot, map, cell, save, { op: "br_on_non_null", depth: 0 }, ...op.then],
            };
            const compare = current[i + 1];
            const candidate = current[i - 7];
            const reusable =
              candidate?.op === "local.get" && candidate.index !== save.index && out.at(-7) === candidate;
            out.length -= 6;
            if (identity && compare?.op === "call" && physicalFunctionIndex(mod, compare.funcIdx) === identity.helper) {
              const left = reusable ? candidate.index : leftLocal();
              if (left !== undefined) {
                // The live object test also proves a non-null data hit. Delay
                // only a plain local load, never an expression on the LHS.
                // Record both uses on fresh instructions. Until the storage
                // pass commits, the miss still consumes the original local.
                const field =
                  fields &&
                  view.op === "global.get" &&
                  view.index === fields.vector &&
                  physicalFunctionIndex(mod, bind.funcIdx) === fields.binder
                    ? fields.fields[slot.value]
                    : undefined;
                const projected = field && field.key === key.index;
                const payload = projected ? { ...cell } : cell;
                const fallback = projected ? { ...hit } : hit;
                if (projected) (field.comparisons ??= new Map()).set(payload, fallback);
                if (reusable) out.pop();
                else out.push(set(left));
                out.push(
                  view,
                  slot,
                  map,
                  payload,
                  save,
                  { op: "object.is", type: identity.object },
                  {
                    op: "if",
                    blockType: { kind: "val", type: i32 },
                    then: sameObject(get(left), hit),
                    else: [
                      get(left),
                      { ...read, body: [fallback, { op: "br_on_non_null", depth: 0 }, ...op.then] },
                      compare,
                    ],
                  },
                );
                i++;
              } else out.push(read);
            } else out.push(read);
            continue;
          }
        }
        out.push(rewriteChildren(op, child));
      }
      return out;
    });
  let changed = false;
  const shared = lower(() => undefined);
  const types = identity && indexPhysicalTypes(mod.types).entries;
  const functions = mod.functions.map((fn) => {
    const signature = types ? types[fn.typeIdx]?.definition : undefined;
    const locals = [...fn.locals];
    let scratch: number | undefined;
    const leftLocal = () => {
      if (signature?.kind !== "func") return;
      if (scratch === undefined) {
        scratch = signature.params.length + locals.length;
        locals.push({ name: "identityLeft", type: anyref });
      }
      return scratch;
    };
    const next = (identity ? lower(leftLocal) : shared)(fn.body);
    if (next === fn.body) return fn;
    changed = true;
    return { ...fn, body: next, locals };
  });
  return changed ? { ...mod, functions } : mod;
}

/** Allocate only private resources. The global table stays all misses and never roots a JS receiver. */
export function createReceiverLayoutBodies<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  targets: ReceiverReadTargets,
  size: number,
  parent: StructTypeDef,
  subtype: number,
) {
  const { object, propMap, propEntry, createWithPrototype } = slots;
  const slot = parent.fields.length;
  const sentinel = mod.globals.length;
  const misses = sentinel + 1;
  const nil: NeutralInstr = { op: "object.null", type: ANY_OBJECT };
  const view = receiverViewType(slots);
  const table = (length = size, typeIdx = view): NeutralInstr[] => [
    globalGet(sentinel),
    n(length),
    { op: "sequence.new", type: typeIdx },
  ];
  const functions = [...mod.functions];
  functions[createWithPrototype] = promoteReceiver(functions[createWithPrototype]!, slots, subtype, table());
  const retire = functions.length;
  const bind = retire + 1;
  const signature = (third: ValType) => ({
    kind: "func" as const,
    params: [anyref, anyref, third, i32],
    results: [anyref],
  });
  functions.push(
    {
      name: "__retire_layout",
      typeIdx: subtype + 1,
      exported: false,
      locals: [],
      body: [
        get(0),
        { op: "object.is", type: subtype },
        // Reentrant callers hold this same vector in a local. Swapping the field would leave stale views.
        ifEmpty([
          get(0),
          { op: "object.as", type: subtype },
          recordGet(subtype, slot),
          n(0),
          globalGet(sentinel),
          n(size),
          { op: "sequence.fill", type: view },
        ]),
      ],
    },
    bindLayout(slots, subtype + 2, subtype, slot, targets),
  );
  const module = {
    ...mod,
    functions,
    types: [
      ...mod.types,
      {
        kind: "struct",
        name: "$MethodReceiver",
        superTypeIdx: object,
        final: true,
        // promoteReceiver constructs the immutable view with sequence.new (record.new
        // after field projection). Only the separate miss arm may supply null.
        fields: [...parent.fields, { name: "resolved", type: { kind: "ref", typeIdx: view }, mutable: false }],
      },
      { kind: "func", params: [nullableRef(object)], results: [] },
      signature(targets.fused === undefined ? anyref : i32),
    ],
    globals: [
      ...mod.globals,
      {
        name: "unresolved",
        type: { kind: "ref", typeIdx: propEntry },
        mutable: false,
        init: [
          { op: "object.null", type: COMPARABLE_OBJECT },
          nil,
          n(unavailable),
          n(0),
          nil,
          nil,
          { op: "record.new", type: propEntry },
        ],
      },
      { name: "unresolvedLayout", type: { kind: "ref", typeIdx: view }, mutable: false, init: table() },
    ],
  } satisfies M;

  const readBinders = new Set<number>();
  // Mixed modules need both miss signatures only if a direct site survives the key budget.
  let direct = targets.fused === undefined ? bind : undefined;
  function directBinder(): number {
    if (direct !== undefined) return direct;
    const type = indexPhysicalTypes(module.types).entries.length;
    module.types.push(signature(anyref));
    direct = functions.push(bindLayout(slots, type, subtype, slot, { get: targets.get })) - 1;
    return direct;
  }

  return {
    module,
    sentinel,
    retire,
    binder: bind,
    lowerReads: <Complete extends PhysicalModuleStorage<NeutralInstr>>(
      complete: Complete,
      identity?: number,
      fields?: ModuleFieldStorage,
    ) =>
      lowerBoundFieldReads(
        complete,
        slots,
        readBinders,
        identity === undefined ? undefined : { helper: identity, object },
        fields,
      ),
    moduleFields(index: number, length: number) {
      return {
        vector: {
          name: "moduleFields",
          type: { kind: "ref" as const, typeIdx: propMap },
          mutable: false,
          init: table(length, propMap),
        },
        bind: bindLayout(slots, subtype + 2, subtype, slot, targets, index),
        clear(start: number, count: number): NeutralInstr[] {
          return [globalGet(index), n(start), globalGet(sentinel), n(count), { op: "sequence.fill", type: propMap }];
        },
      };
    },
    view(receiver: number, layout: number, nullableMiss = false): NeutralInstr[] {
      return [
        get(receiver),
        { op: "object.is", type: subtype },
        {
          op: "if",
          blockType: { kind: "val", type: nullableRef(view) },
          then: [get(receiver), { op: "object.as", type: subtype }, recordGet(subtype, slot)],
          else: nullableMiss ? [{ op: "object.null", type: view }] : [globalGet(misses)],
        },
        set(layout),
      ];
    },
    read(
      layout: NeutralInstr,
      value: number,
      base: NeutralInstr,
      key: NeutralInstr,
      third: NeutralInstr,
      index: number,
      resolve = third.op === "local.get" ? directBinder() : bind,
    ): NeutralInstr[] {
      readBinders.add(resolve);
      // The sentinel, tombstoneOwnEntry and data-to-accessor conversion all clear
      // value before JS can observe the entry. A non-null load thus proves a data hit
      // for this bound read only. A null payload can also be data: resolve its kind.
      return [
        ...boundFieldValue(slots, layout, index),
        tee(value),
        { op: "object.is_null" },
        {
          op: "if",
          blockType: { kind: "val", type: anyref },
          then: [base, key, third, n(index), { op: "call", funcIdx: resolve }],
          else: [get(value)],
        },
      ];
    },
  };
}
