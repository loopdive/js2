// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the option `freezeBuiltIns` (#9262) does when a program starts, and what `lockdown` and `harden` (#9315) need of the realm. */
import { REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { argumentVectorEach, argumentVectorElement } from "./argument-vector-bodies.js";
import { buildArgumentVector } from "./builtin-caller-bodies.js";
import { ensureBuiltinRealm } from "./builtin-function-bodies.js";
import { BUILTIN_FIXED_FLAG } from "./builtin-function-layouts.js";
import { entryField } from "./builtin-function-property-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { i32Const as n, ifEmpty, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { type FreshArrayAppend, appendToFreshArray } from "./dense-array-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  FROZEN_OBJECT,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  asOrdinaryObject,
  objectFlags,
} from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

const [keepsGlobalObject, vector, position, object, entry, word] = [0, 1, 2, 3, 7, 8];

interface NewArray {
  readonly createArray: FuncHandle;
  readonly freshArray: FreshArrayAppend;
}
const emptyArray = ({ createArray }: NewArray): NeutralInstr[] => [
  { op: "f64.const", value: 0 },
  { op: "call", funcIdx: createArray },
];

/** Every object and function the realm holds, as an argument vector; `without` one of them. */
const heldBuiltIns = (d: BuiltinFunctionPrototypeOperands, without?: number): NeutralInstr[] =>
  buildArgumentVector({ objVecArrTypeIdx: d.vectorArrayTypeIdx, objVecTypeIdx: d.vectorTypeIdx }, [
    ...d.entries.map(({ singleton }): NeutralInstr[] => [
      { op: "global.get", index: singleton },
      { op: "value.from_object" },
    ]),
    ...[d.objectPrototype, ...d.objects.map(({ global }) => global)]
      .filter((index) => index !== without)
      .map((index): NeutralInstr[] => [{ op: "global.get", index }]),
  ]);

/** `js.object.built-ins() -> array`: every object and function the realm holds but the global object. */
export function buildBuiltInsDefinition(d: BuiltinFunctionPrototypeOperands & NewArray): SourceObjectDefinition {
  const [held, at, array] = [0, 1, 2];
  return {
    locals: [
      { name: "builtIns", type: { kind: "externref" } },
      { name: "position", type: { kind: "i32" } },
      { name: "array", type: { kind: "externref" } },
    ],
    body: [
      ...ensureBuiltinRealm(d),
      ...heldBuiltIns(d, d.globalObject?.object),
      set(held),
      ...emptyArray(d),
      set(array),
      ...argumentVectorEach(
        d,
        [get(held)],
        at,
        1,
        appendToFreshArray(d.freshArray, [get(array)], argumentVectorElement(d, [get(held)], [get(at)])),
      ),
      get(array),
    ],
  };
}

const storageOf = (
  d: Pick<BuiltinFunctionPrototypeOperands, "objectTypeIdx" | "bag">,
  value: readonly NeutralInstr[],
): NeutralInstr[] => [...value, { op: "call", funcIdx: d.bag }, ...asOrdinaryObject(d.objectTypeIdx)];

/** The locals of a walk over the stored properties of the built-in in `object`, from the local `object` on. */
const walkLocals = (d: BuiltinFunctionPrototypeOperands): SourceObjectDefinition["locals"] => [
  { name: "object", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
  { name: "map", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
  { name: "cursor", type: { kind: "i32" } },
  { name: "capacity", type: { kind: "i32" } },
  { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
];

/**
 * `each` for every property that the built-in in the local `object` stores, in the local `object + 4`. These are not its
 * own keys, which the realm does not know of every built-in, but all that the program can have changed.
 */
const eachStoredProperty = (
  d: BuiltinFunctionPrototypeOperands,
  object: number,
  each: NeutralInstr[],
): NeutralInstr[] => {
  const [map, cursor, capacity, entry] = [object + 1, object + 2, object + 3, object + 4];
  return [
    get(object),
    { op: "object.non_null" },
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.props },
    tee(map),
    { op: "object.non_null" },
    { op: "sequence.length" },
    set(capacity),
    ...scanLivePropertyEntries(
      { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
      { map, cursor, capacity, entry },
      each,
    ),
  ];
};

/** `js.object.built-in-keys(builtIn) -> array`: the keys of the properties that a built-in stores. */
export function buildBuiltInKeysDefinition(d: BuiltinFunctionPrototypeOperands & NewArray): SourceObjectDefinition {
  const [array, object, entry] = [1, 2, 6];
  return {
    locals: [{ name: "array", type: { kind: "externref" } }, ...walkLocals(d)],
    body: [
      ...storageOf(d, [get(0)]),
      set(object),
      ...emptyArray(d),
      set(array),
      ...eachStoredProperty(
        d,
        object,
        appendToFreshArray(
          d.freshArray,
          [get(array)],
          [
            get(entry),
            { op: "object.non_null" },
            { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.key },
            { op: "value.from_object" },
          ],
        ),
      ),
      get(array),
    ],
  };
}

/** `js.object.built-in-link(builtIn) -> object or null`: what the storage of a built-in has as its prototype. */
export const buildBuiltInLinkDefinition = (
  d: Pick<BuiltinFunctionPrototypeOperands, "objectTypeIdx" | "bag">,
): SourceObjectDefinition => ({
  locals: [],
  body: [
    ...storageOf(d, [get(0)]),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.proto },
    { op: "value.from_object" },
  ],
});

/**
 * `js.object.harden-mark(object, marks) -> i32`: gives `object`, which is no proxy, the brand `hardened` or takes it;
 * answers whether it had the brand. A mark on the object and no set of them, which would keep each one alive.
 */
export function buildHardenMarkDefinition(
  d: Pick<BuiltinFunctionPrototypeOperands, "objectTypeIdx" | "bag">,
): SourceObjectDefinition {
  const [marks, object, word] = [1, 2, 3];
  return {
    locals: [
      { name: "object", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "word", type: { kind: "i32" } },
    ],
    body: [
      ...storageOf(d, [get(0)]),
      tee(object),
      { op: "object.non_null" },
      get(object),
      { op: "object.non_null" },
      { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
      tee(word),
      n(REALM_BRAND.hardened),
      { op: "i32.or" },
      get(word),
      n(~REALM_BRAND.hardened),
      { op: "i32.and" },
      get(marks),
      { op: "select" },
      { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
      get(word),
      n(REALM_BRAND.hardened),
      { op: "i32.and" },
      n(0),
      { op: "i32.ne" },
    ],
  };
}

/**
 * `js.object.freeze-built-ins(keepsGlobalObject)`: SetIntegrityLevel(frozen) of every object and function the realm
 * holds. (#9315) `lockdown` leaves the global object as it is, and `harden` stops at the others. For the option it
 * stays extensible, since a program may add globals: of its properties the built-ins become read-only, which are the
 * configurable ones. The objects' flags refuse a property that the realm does not know. A frozen object loses the fixed
 * mark, whose abort is for a write that takes effect.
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
    n(FROZEN_OBJECT | REALM_BRAND.hardened),
    { op: "i32.or" },
    { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
  ];
  const freezeOne: NeutralInstr[] = [
    ...eachStoredProperty(d, object, [
      ...field(entry, d.entryTypeIdx, PROP_ENTRY_FIELD.flags),
      tee(word),
      n(flags.configurable),
      { op: "i32.and" },
      ...structuredClone(isGlobalObject),
      { op: "i32.eqz" },
      { op: "i32.or" },
      ifEmpty(freezeEntry),
    ]),
    ...isGlobalObject,
    ifEmpty([], freezeObject),
  ];
  return {
    locals: [
      { name: "builtIns", type: { kind: "externref" } },
      { name: "position", type: { kind: "i32" } },
      ...walkLocals(d),
      { name: "word", type: { kind: "i32" } },
    ],
    body: [
      ...ensureBuiltinRealm(d),
      ...heldBuiltIns(d),
      set(vector),
      ...argumentVectorEach(d, [get(vector)], position, 1, [
        ...storageOf(d, argumentVectorElement(d, [get(vector)], [get(position)])),
        set(object),
        ...structuredClone(isGlobalObject),
        get(keepsGlobalObject),
        { op: "i32.and" },
        ifEmpty([], freezeOne),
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
