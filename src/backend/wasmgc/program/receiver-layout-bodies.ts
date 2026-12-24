// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

export interface ReceiverReadTargets {
  readonly get: number;
  readonly fused?: number;
}

export interface NativeReceiverSlots {
  readonly records?: {
    readonly create: number;
    readonly fresh: number;
    /** What makes a new closure a source function object. */
    readonly initFunctions: readonly number[];
    readonly prototypeKey: number;
    readonly construction?: {
      readonly constructible: number;
      readonly closureLayout?: number;
      readonly isFunction: number;
      readonly isUndefined: number;
      readonly primitive: ReadonlySet<number>;
    };
    /** The function objects of source closures. `match` answers `source` for exactly these. */
    readonly closure?: { readonly root: number; readonly match: number; readonly source: number };
    readonly copy?: number;
    readonly copyFour?: number;
    readonly replace?: number;
    readonly fieldRead?: number;
    readonly set: number;
    readonly undefinedGlobal: number;
  };
  readonly recordsOnly?: boolean;
  /** (#9045) The places that make instances of sealed constructors, which are no records. */
  readonly sealedAllocations?: number;
  readonly cursor?: {
    readonly functions: readonly number[];
    readonly methodBag?: number;
    /** (#8480) The field of the method bag that holds the method's identity. */
    readonly firstSlot: number;
    readonly initAscii?: number;
    readonly initFunctions: readonly number[];
    readonly sameValue: number;
  };
  readonly fieldTest?: { readonly truth: number; readonly boolean: number };
  readonly getter?: { readonly call: number; readonly match: number; readonly source: number };
  readonly createWithPrototype: number;
  readonly findOwn: number;
  readonly receiver: number;
  /** The receiver of sloppy code (`sloppy-receiver-prologue.ts`), if the module holds any. */
  readonly sloppyReceiver?: number;
  readonly state: number;
  readonly initialize: number;
  readonly object: number;
  readonly propMap: number;
  readonly propEntry: number;
  readonly hashedString: number;
  readonly stringWrapper?: number;
  readonly insert: number;
  readonly grow: number;
  readonly initializers: readonly number[];
}

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const unavailable = flags.accessor | flags.tombstone;

// Limit the per-instance allocation to receivers of large prototypes. This is a cost heuristic only.
// At 128 own properties the Acorn self-parse retained all hits while promoting one object instead of 8,927.
export const MIN_PROTOTYPE_SIZE = 128;

function promoteReceiver(
  original: WasmFunction<NeutralInstr>,
  object: number,
  subtype: number,
  table: NeutralInstr[],
): WasmFunction<NeutralInstr> {
  // Both paths use the native constructor's exact field initializers, evaluated once on the selected path.
  return {
    ...original,
    body: [
      get(0),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty([
        get(0),
        field(object, OBJECT_FIELD.count),
        n(MIN_PROTOTYPE_SIZE),
        { op: "i32.ge_u" },
        ifEmpty([...original.body.slice(0, -1), ...table, { op: "record.new", type: subtype }, { op: "return" }]),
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
  const { object, propEntry, stringWrapper, propMap } = slots;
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
          field(object, OBJECT_FIELD.proto),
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
    { op: "sequence.set", type: slots.propMap },
  ];
  if (!getter) return resolve;
  return [
    ...layout,
    get(3),
    { op: "sequence.get", type: propMap },
    tee(at.entry),
    field(propEntry, PROP_ENTRY_FIELD.flags),
    n(flags.tombstone),
    { op: "i32.and" },
    ifEmpty(resolve),
    get(at.entry),
    field(propEntry, PROP_ENTRY_FIELD.flags),
    n(flags.accessor),
    { op: "i32.and" },
    ifEmpty([
      // As in buildAccessorCall, authenticate the *current* source closure.
      // Builtins and absent getters continue through ordinary Get.
      get(at.entry),
      field(propEntry, PROP_ENTRY_FIELD.get),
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
    owner: { name: "owner", type: nullable(ownerType) },
    entry: { name: "entry", type: nullable(propEntry) },
    parent: { name: "parent", type: nullable(object) },
    closure: { name: "getter", type: anyref },
  });
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const identityOnly: NeutralInstr[] = [
    field(object, OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
  ];
  const layout = moduleFields === undefined ? [get(at.owner), field(subtype, slot)] : [global(moduleFields)];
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
          global(slots.state),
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
            : [get(at.owner), field(object, OBJECT_FIELD.props), { op: "object.is_null" } as const, miss]),
          ...resolveEntry(slots, at, layout, identityOnly, moduleFields !== undefined),
          get(at.entry),
          field(propEntry, PROP_ENTRY_FIELD.value),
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
    { op: "sequence.get", type: slots.propMap },
    field(slots.propEntry, PROP_ENTRY_FIELD.value),
  ];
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
  const nil: NeutralInstr = { op: "object.null", type: flags.noneHeap };
  const table = (length = size): NeutralInstr[] => [global(sentinel), n(length), { op: "sequence.new", type: propMap }];
  const functions = [...mod.functions];
  functions[createWithPrototype] = promoteReceiver(functions[createWithPrototype]!, object, subtype, table());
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
          field(subtype, slot),
          n(0),
          global(sentinel),
          n(size),
          { op: "sequence.fill", type: propMap },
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
        fields: [...parent.fields, { name: "resolved", type: nullable(propMap), mutable: false }],
      },
      { kind: "func", params: [nullable(object)], results: [] },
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
      { name: "unresolvedLayout", type: { kind: "ref", typeIdx: propMap }, mutable: false, init: table() },
    ],
  } satisfies M;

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
    retire,
    moduleFields(index: number, length: number) {
      return {
        vector: {
          name: "moduleFields",
          type: { kind: "ref" as const, typeIdx: propMap },
          mutable: false,
          init: table(length),
        },
        bind: bindLayout(slots, subtype + 2, subtype, slot, targets, index),
        clear(start: number, count: number): NeutralInstr[] {
          return [global(index), n(start), global(sentinel), n(count), { op: "sequence.fill", type: propMap }];
        },
      };
    },
    view(receiver: number, layout: number): NeutralInstr[] {
      return [
        get(receiver),
        { op: "object.is", type: subtype },
        {
          op: "if",
          blockType: { kind: "val", type: nullable(propMap) },
          then: [get(receiver), { op: "object.as", type: subtype }, field(subtype, slot)],
          else: [global(misses)],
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
