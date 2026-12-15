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
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";

export interface NativeReceiverSlots {
  readonly records?: {
    readonly create: number;
    readonly fresh: number;
    readonly initFunction: number;
    readonly prototypeKey: number;
    readonly replace?: number;
    readonly set: number;
    readonly undefinedGlobal: number;
  };
  readonly recordsOnly?: boolean;
  readonly createWithPrototype: number;
  readonly findOwn: number;
  readonly receiver: number;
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
const global = (index: number): Instr => ({ op: "global.get", index });
const field = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
const unavailable = flags.accessor | flags.tombstone;

// Limit the per-instance allocation to receivers of large prototypes. This is a cost heuristic only.
// At 128 own properties the Acorn self-parse retained all hits while promoting one object instead of 8,927.
export const MIN_PROTOTYPE_SIZE = 128;

function promoteReceiver(original: WasmFunction, object: number, subtype: number, table: Instr[]): WasmFunction {
  // Both paths use the native constructor's exact field initializers, evaluated once on the selected path.
  return {
    ...original,
    body: [
      get(0),
      { op: "ref.is_null" },
      { op: "i32.eqz" },
      ifEmpty([
        get(0),
        field(object, OBJECT_FIELD.count),
        n(MIN_PROTOTYPE_SIZE),
        { op: "i32.ge_u" },
        ifEmpty([...original.body.slice(0, -1), ...table, { op: "struct.new", typeIdx: subtype }, { op: "return" }]),
      ]),
      ...original.body,
    ],
  };
}

/** Resolve at most one prototype edge. The native own probes never invoke accessors or run JS. */
function bindLayout(
  slots: NativeReceiverSlots,
  typeIdx: number,
  subtype: number,
  slot: number,
  fused: number,
  moduleFields?: number,
): WasmFunction {
  const { object, propEntry, stringWrapper } = slots;
  const ownerType = moduleFields === undefined ? subtype : object;
  const { at, locals } = localSlotTable(4, {
    owner: { name: "owner", type: nullable(ownerType) },
    entry: { name: "entry", type: nullable(propEntry) },
    parent: { name: "parent", type: nullable(object) },
  });
  const miss: Instr = { op: "br_if", depth: 0 };
  const parentMiss: Instr = { op: "br_if", depth: 1 };
  const identityOnly: Instr[] = [field(object, OBJECT_FIELD.flags), n(BUILTIN_IDENTITY_ONLY_FLAG), { op: "i32.and" }];
  const find: Instr[] = [get(1), { op: "call", funcIdx: slots.findOwn }, tee(at.entry), { op: "ref.is_null" }];
  return {
    name: moduleFields === undefined ? "__bind_layout" : "__bind_module_field",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          get(0),
          { op: "ref.test", typeIdx: ownerType },
          { op: "i32.eqz" },
          miss,
          global(slots.state),
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(0),
          { op: "ref.cast", typeIdx: ownerType },
          tee(at.owner),
          ...identityOnly,
          miss,
          // Module fields are own-only. Avoid forcing a lazy record into ordinary storage.
          ...(moduleFields === undefined
            ? []
            : [get(at.owner), field(object, OBJECT_FIELD.props), { op: "ref.is_null" } as const, miss]),
          get(at.owner),
          ...find,
          moduleFields !== undefined
            ? miss
            : ifEmpty([
                get(at.owner),
                field(object, OBJECT_FIELD.proto),
                tee(at.parent),
                { op: "ref.is_null" },
                parentMiss,
                ...(stringWrapper === undefined
                  ? []
                  : [get(at.parent), { op: "ref.test", typeIdx: stringWrapper } as const, parentMiss]),
                get(at.parent),
                ...identityOnly,
                parentMiss,
                get(at.parent),
                ...find,
                parentMiss,
              ]),
          ...maskOwnDataEntryFlags(propEntry, at.entry),
          miss,
          ...(moduleFields === undefined ? [get(at.owner), field(subtype, slot)] : [global(moduleFields)]),
          get(3),
          get(at.entry),
          { op: "array.set", typeIdx: slots.propMap },
          get(at.entry),
          field(propEntry, PROP_ENTRY_FIELD.value),
          { op: "return" },
        ],
      },
      // The exact receiver, key and diagnostics reach the existing Get, including its original throw point.
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: fused },
    ],
  };
}

/** Allocate only private resources. The global table stays all misses and never roots a JS receiver. */
export function createReceiverLayoutBodies<M extends PhysicalModuleStorage>(
  mod: M,
  slots: NativeReceiverSlots,
  fused: number,
  size: number,
  parent: StructTypeDef,
  subtype: number,
) {
  const { object, propMap, propEntry, createWithPrototype } = slots;
  const slot = parent.fields.length;
  const sentinel = mod.globals.length;
  const misses = sentinel + 1;
  const nil: Instr = { op: "ref.null", typeIdx: flags.noneHeap };
  const table = (length = size): Instr[] => [global(sentinel), n(length), { op: "array.new", typeIdx: propMap }];
  const functions = [...mod.functions];
  functions[createWithPrototype] = promoteReceiver(functions[createWithPrototype]!, object, subtype, table());
  const retire = functions.length;
  const bind = retire + 1;
  functions.push(
    {
      name: "__retire_layout",
      typeIdx: subtype + 1,
      exported: false,
      locals: [],
      body: [
        get(0),
        { op: "ref.test", typeIdx: subtype },
        // Reentrant callers hold this same vector in a local. Swapping the field would leave stale views.
        ifEmpty([
          get(0),
          { op: "ref.cast", typeIdx: subtype },
          field(subtype, slot),
          n(0),
          global(sentinel),
          n(size),
          { op: "array.fill", typeIdx: propMap },
        ]),
      ],
    },
    bindLayout(slots, subtype + 2, subtype, slot, fused),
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
      { kind: "func", params: [anyref, anyref, i32, i32], results: [anyref] },
    ],
    globals: [
      ...mod.globals,
      {
        name: "unresolved",
        type: { kind: "ref", typeIdx: propEntry },
        mutable: false,
        init: [{ op: "ref.null.eq" }, nil, n(unavailable), n(0), nil, nil, { op: "struct.new", typeIdx: propEntry }],
      },
      { name: "unresolvedLayout", type: { kind: "ref", typeIdx: propMap }, mutable: false, init: table() },
    ],
  } satisfies M;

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
        bind: bindLayout(slots, subtype + 2, subtype, slot, fused, index),
        clear(start: number, count: number): Instr[] {
          return [global(index), n(start), global(sentinel), n(count), { op: "array.fill", typeIdx: propMap }];
        },
      };
    },
    view(receiver: number, layout: number): Instr[] {
      return [
        get(receiver),
        { op: "ref.test", typeIdx: subtype },
        {
          op: "if",
          blockType: { kind: "val", type: nullable(propMap) },
          then: [get(receiver), { op: "ref.cast", typeIdx: subtype }, field(subtype, slot)],
          else: [global(misses)],
        },
        set(layout),
      ];
    },
    read(
      layout: Instr,
      cell: number,
      base: Instr,
      key: Instr,
      diagnostic: Instr,
      index: number,
      resolve = bind,
    ): Instr[] {
      // A descriptor keeps its identity through growth. Deletion tombstones it, accessor conversion
      // changes its flags, and a plain value write is observed by the load on every hit.
      return [
        layout,
        n(index),
        { op: "array.get", typeIdx: propMap },
        tee(cell),
        field(propEntry, PROP_ENTRY_FIELD.flags),
        n(unavailable),
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "val", type: anyref },
          then: [base, key, diagnostic, n(index), { op: "call", funcIdx: resolve }],
          else: [get(cell), field(propEntry, PROP_ENTRY_FIELD.value)],
        },
      ];
    },
  };
}
