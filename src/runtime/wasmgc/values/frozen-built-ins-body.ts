// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9262) What the option `freezeBuiltIns` does when a program starts. */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { argumentVectorEach, argumentVectorElement } from "./argument-vector-bodies.js";
import { buildArgumentVector } from "./builtin-caller-bodies.js";
import { ensureBuiltinRealm } from "./builtin-function-bodies.js";
import { BUILTIN_FIXED_FLAG } from "./builtin-function-layouts.js";
import { entryField } from "./builtin-function-property-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { i32Const as n, ifEmpty, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  FROZEN_OBJECT,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  asOrdinaryObject,
  objectFlags,
} from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

const [vector, position, object, map, cursor, capacity, entry, word] = [0, 1, 2, 3, 4, 5, 6, 7];

/** Every object and function the realm holds, as an argument vector. */
const heldBuiltIns = (d: BuiltinFunctionPrototypeOperands): NeutralInstr[] =>
  buildArgumentVector({ objVecArrTypeIdx: d.vectorArrayTypeIdx, objVecTypeIdx: d.vectorTypeIdx }, [
    ...d.entries.map(({ singleton }): NeutralInstr[] => [
      { op: "global.get", index: singleton },
      { op: "value.from_object" },
    ]),
    ...[d.objectPrototype, ...d.objects.map(({ global }) => global)].map((index): NeutralInstr[] => [
      { op: "global.get", index },
    ]),
  ]);

/**
 * `js.object.freeze-built-ins()`: SetIntegrityLevel(frozen) of every object and function the realm holds. Only the
 * global object stays extensible, since a program may add globals: of its properties the built-ins become read-only,
 * which are the configurable ones. The walk is over the stored entries, not the own keys, which the realm does not know
 * of every built-in: the objects' flags refuse the others. A frozen object loses the fixed mark, whose abort is for a
 * write that takes effect.
 */
export function buildFreezeBuiltInsDefinition(d: BuiltinFunctionPrototypeOperands): SourceObjectDefinition {
  const field = (local: number, type: number, index: number): NeutralInstr[] => [
    get(local),
    { op: "object.non_null" },
    { op: "record.get", type, field: index },
  ];
  const isGlobalObject: NeutralInstr[] = d.globalObject
    ? [
        get(object),
        { op: "global.get", index: d.globalObject.object },
        ...asOrdinaryObject(d.objectTypeIdx),
        { op: "object.same" },
      ]
    : [n(0)];
  // An accessor has no attribute [[Writable]], and its bit is clear.
  const freezeEntry: NeutralInstr[] = [
    get(entry),
    { op: "object.non_null" },
    get(word),
    n(~(flags.writable | flags.configurable)),
    { op: "i32.and" },
    // A property that was read-only before keeps other objects from having their own, as ever.
    n(flags.frozenBuiltIn),
    n(0),
    get(word),
    n(flags.writable),
    { op: "i32.and" },
    { op: "select" },
    { op: "i32.or" },
    { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.flags },
  ];
  const freezeObject: NeutralInstr[] = [
    get(object),
    { op: "object.non_null" },
    ...field(object, d.objectTypeIdx, OBJECT_FIELD.flags),
    n(~BUILTIN_FIXED_FLAG),
    { op: "i32.and" },
    n(FROZEN_OBJECT),
    { op: "i32.or" },
    { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
  ];
  return {
    locals: [
      { name: "builtIns", type: { kind: "externref" } },
      { name: "position", type: { kind: "i32" } },
      { name: "object", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "map", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
      { name: "cursor", type: { kind: "i32" } },
      { name: "capacity", type: { kind: "i32" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "word", type: { kind: "i32" } },
    ],
    body: [
      ...ensureBuiltinRealm(d),
      ...heldBuiltIns(d),
      set(vector),
      ...argumentVectorEach(d, [get(vector)], position, 1, [
        ...argumentVectorElement(d, [get(vector)], [get(position)]),
        { op: "call", funcIdx: d.bag },
        ...asOrdinaryObject(d.objectTypeIdx),
        set(object),
        ...field(object, d.objectTypeIdx, OBJECT_FIELD.props),
        tee(map),
        { op: "object.non_null" },
        { op: "sequence.length" },
        set(capacity),
        ...scanLivePropertyEntries(
          { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
          { map, cursor, capacity, entry },
          [
            ...field(entry, d.entryTypeIdx, PROP_ENTRY_FIELD.flags),
            tee(word),
            n(flags.configurable),
            { op: "i32.and" },
            ...structuredClone(isGlobalObject),
            { op: "i32.eqz" },
            { op: "i32.or" },
            ifEmpty(freezeEntry),
          ],
        ),
        ...isGlobalObject,
        ifEmpty([], freezeObject),
      ]),
    ],
  };
}

/** Whether (an i32, not 0) the object or function in parameter 0 is frozen by its flags, as every built-in is. */
export const isFrozenBuiltIn = (d: BuiltinFunctionPrototypeOperands): NeutralInstr[] => [
  ...objectFlags(d.objectTypeIdx, [get(0), { op: "call", funcIdx: d.bag }]),
  n(flags.frozen),
  { op: "i32.and" },
];

/**
 * `js.object.may-override(object, key) -> i32`: whether the start made the own property `key` of `object` read-only,
 * which then does not keep another object from having its own (`mayOverride` of `js.object.set`).
 */
export const buildMayOverrideDefinition = (d: BuiltinFunctionPrototypeOperands): SourceObjectDefinition => ({
  locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }],
  body: [
    get(0),
    get(1),
    { op: "call", funcIdx: d.findOwn },
    tee(2),
    { op: "object.is_null" },
    ifEmpty([n(0), { op: "return" }]),
    ...entryField(d, 2, PROP_ENTRY_FIELD.flags),
    n(flags.frozenBuiltIn),
    { op: "i32.and" },
    n(0),
    { op: "i32.ne" },
  ],
});
