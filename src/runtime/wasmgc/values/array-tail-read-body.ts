// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  exactUnsignedIndex,
  i32Const as n,
  i32Local,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "./emit-idioms.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { BUILTIN_FIXED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { tombstoneOwnEntry } from "./builtin-function-property-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { buildOrdinaryObjectNewDataEntry } from "./ordinary-object-descriptor-data.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  testBrand,
} from "./ordinary-object-descriptor-common.js";

const missAt = (depth: number): NeutralInstr => ({ op: "br_if", depth });
const miss = missAt(0);

type Operands = Pick<
  BuiltinFunctionPrototypeOperands,
  "state" | "objectTypeIdx" | "entryTypeIdx" | "mapTypeIdx" | "findOrdinary" | "lengthKey"
>;
type Definition = { locals: LocalDef[]; body: NeutralInstr[] };

type Push = {
  kind: "push";
  arrayPrototype: number;
  objectPrototype: number;
  objGrowIdx: FuncHandle;
  objInsertIdx: FuncHandle;
};
type Mutation = { kind: "pop" | "shift" } | Push;

/** The locals `arrayProofs` writes. */
const proofLocals = (d: Operands) => ({
  value: { name: "value", type: { kind: "anyref" } } as const,
  object: { name: "object", type: nullableRef(d.objectTypeIdx) },
  entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
});
type ProofSlots = Readonly<Record<keyof ReturnType<typeof proofLocals>, number>>;

/** A failed check in `body` leaves with the null reference: the caller takes the ordinary path. */
const orMiss = (body: NeutralInstr[]): NeutralInstr[] => [
  { op: "block", blockType: { kind: "empty" }, body },
  { op: "value.null" },
];

/** The checks of a live object and of its own data properties. A failed one branches `depth` blocks out. */
function arrayProofs(d: Operands, { value, object, entry }: ProofSlots) {
  /** The object on the stack in `owner`; pushes its flags. */
  const objectGuard = (depth = 0, owner = object): NeutralInstr[] => [
    tee(value),
    objectIs(d.objectTypeIdx),
    { op: "i32.eqz" },
    missAt(depth),
    get(value),
    objectAs(d.objectTypeIdx),
    tee(owner),
    recordGet(d.objectTypeIdx, OBJECT_FIELD.flags),
  ];
  const find = (owner: number, property: readonly NeutralInstr[]): NeutralInstr[] => [
    get(owner),
    { op: "object.non_null" },
    ...property,
    { op: "call", funcIdx: d.findOrdinary },
  ];
  /** The own data entry of `property` in `entry`. */
  const ownEntry = (
    property: readonly NeutralInstr[],
    writable: boolean,
    owner: number,
    depth: number,
  ): NeutralInstr[] => [
    ...find(owner, property),
    tee(entry),
    { op: "object.is_null" },
    missAt(depth),
    ...maskOwnDataEntryFlags(d.entryTypeIdx, entry, writable),
    ...(writable ? [n(flags.writable), { op: "i32.ne" } as const] : []),
    missAt(depth),
  ];
  return {
    find,
    objectGuard,
    ownEntry,
    ownData: (property: readonly NeutralInstr[], writable = false, owner = object): NeutralInstr[] => [
      ...ownEntry(property, writable, owner, 0),
      get(entry),
      recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
    ],
    /** The first parameter in `object`; pushes its flags. */
    receiver: (): NeutralInstr[] => [
      { op: "global.get", index: d.state },
      n(BUILTIN_REALM_INITIALIZED),
      { op: "i32.ne" },
      miss,
      get(0),
      { op: "value.to_object" },
      ...objectGuard(),
    ],
    /** The object on the stack in `value`, an integer. */
    integerGuard: (depth = 0): NeutralInstr[] => [
      tee(value),
      objectIs(SMALL_INTEGER),
      { op: "i32.eqz" },
      missAt(depth),
    ],
    integer: (): NeutralInstr[] => [get(value), objectAs(SMALL_INTEGER), { op: "integer.unbox" }],
  };
}

type Proofs = ReturnType<typeof arrayProofs>;

/** Read or mutate the tail, or (#8512) take the first element, after proving the live Array descriptors. */
export function buildArrayTail(
  d: Operands,
  indexKey: FuncHandle,
  mode: { kind: "read" | "index" | "field" } | Mutation,
): Definition {
  switch (mode.kind) {
    case "index":
    case "field":
      return ownDataRead(d, indexKey, mode.kind === "index");
    case "read":
      return tailRead(d, indexKey);
    default:
      return tailMutation(d, indexKey, mode);
  }
}

/**
 * From the last element of the array `parameter 1` of `parameter 0` down: the first one whose field `parameter 2` has a
 * bit of the mask, which `parameter 3` and the optional integer `parameter 4` give together.
 */
export function buildBackwardArrayScan(
  d: Operands,
  { indexRead, fieldRead }: { indexRead: FuncHandle; fieldRead: FuncHandle },
): Definition {
  const { at, locals } = localSlotTable(5, {
    ...proofLocals(d),
    remaining: i32Local("remaining"),
    array: { name: "array", type: nullableRef(d.objectTypeIdx) },
    mask: i32Local("mask"),
    element: { name: "element", type: { kind: "externref" } },
  });
  const { value, remaining, array, mask, element } = at;
  const { receiver, ownData, objectGuard, integerGuard, integer } = arrayProofs(d, at);
  return {
    locals,
    body: orMiss([
      ...receiver(),
      miss,
      ...ownData([get(1)]),
      ...objectGuard(0, array),
      n(flags.arrayExotic),
      { op: "i32.ne" },
      miss,
      ...ownData(d.lengthKey, false, array),
      ...integerGuard(),
      ...integer(),
      set(remaining),
      get(3),
      set(mask),
      get(4),
      { op: "value.to_object" },
      tee(value),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [get(value), ...integerGuard(1), get(mask), ...integer(), { op: "i32.or" }, set(mask)],
      },
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(remaining),
          n(0),
          { op: "i32.le_s" },
          missAt(1),
          get(array),
          { op: "value.from_object" },
          get(remaining),
          n(1),
          { op: "i32.sub" },
          tee(remaining),
          { op: "f64.convert_i32_s" },
          { op: "call", funcIdx: indexRead },
          tee(element),
          { op: "object.is_null" },
          missAt(1),
          get(element),
          get(2),
          { op: "call", funcIdx: fieldRead },
          { op: "value.to_object" },
          ...integerGuard(1),
          get(mask),
          ...integer(),
          { op: "i32.and" },
          { op: "i32.eqz" },
          { op: "br_if", depth: 0 }, // No bit of the mask: go on with the element before.
          get(element),
          { op: "return" },
        ],
      },
    ]),
  };
}

/**
 * One own data property: an array's element (`indexed`) or a plain object's field. A hole, accessor, JS null or other
 * failed proof leaves this single Get to the ordinary path.
 */
function ownDataRead(d: Operands, indexKey: FuncHandle, indexed: boolean): Definition {
  const base = 2;
  const { at, locals } = localSlotTable(base, proofLocals(d));
  const { receiver, ownData } = arrayProofs(d, at);
  const index = base + locals.length;
  const checkedKey: NeutralInstr[] = indexed
    ? [
        ...exactUnsignedIndex(1, index, miss),
        get(index),
        n(-1),
        { op: "i32.eq" },
        miss,
        get(index),
        { op: "call", funcIdx: indexKey },
      ]
    : [get(1)];
  return {
    locals: indexed ? [...locals, i32Local("index")] : locals,
    body: orMiss([
      ...receiver(),
      // No flag at all but an array's brand.
      n(indexed ? flags.arrayExotic : 0),
      { op: "i32.ne" },
      miss,
      ...ownData(checkedKey),
      { op: "value.from_object" },
      { op: "return" },
    ]),
  };
}

/** With an object's flags on the stack: it is an array, whose own data `length` this pushes. */
const arrayLength = (d: Operands, { ownData }: Proofs, writable: boolean): NeutralInstr[] => [
  ...testBrand([], flags.arrayExotic),
  { op: "i32.eqz" },
  miss,
  ...ownData(d.lengthKey, writable),
];

/** The last element of the array `parameter 1` of `parameter 0`. */
function tailRead(d: Operands, indexKey: FuncHandle): Definition {
  const { at, locals } = localSlotTable(2, { ...proofLocals(d), length: i32Local("length") });
  const proofs = arrayProofs(d, at);
  return {
    locals,
    body: orMiss([
      ...proofs.receiver(),
      miss,
      ...proofs.ownData([get(1)]),
      ...proofs.objectGuard(),
      ...arrayLength(d, proofs, false),
      ...proofs.integerGuard(),
      ...proofs.integer(),
      tee(at.length),
      n(0),
      { op: "i32.le_s" },
      miss,
      ...proofs.ownData([get(at.length), n(1), { op: "i32.sub" }, { op: "call", funcIdx: indexKey }]),
      { op: "value.from_object" },
      { op: "return" },
    ]),
  };
}

/** Pop, shift or push one element of the array `parameter 0`. */
function tailMutation(d: Operands, indexKey: FuncHandle, mode: Mutation): Definition {
  const pushing = mode.kind === "push";
  const base = pushing ? 2 : 1;
  const { at, locals } = localSlotTable(base, {
    ...proofLocals(d),
    length: i32Local("length"),
    lengthEntry: { name: "lengthEntry", type: nullableRef(d.entryTypeIdx) },
  });
  const proofs = arrayProofs(d, at);
  const nextLocal = base + locals.length;
  const mutation = pushing
    ? pushElement(d, mode, indexKey, at, proofs, nextLocal)
    : dropElement(d, mode.kind, indexKey, at, proofs, nextLocal);
  return {
    locals: [...locals, ...mutation.locals],
    body: orMiss([
      ...proofs.receiver(),
      n(flags.sealed | BUILTIN_FIXED_FLAG | BUILTIN_IDENTITY_ONLY_FLAG | (pushing ? flags.nonExtensible : 0)),
      { op: "i32.and" },
      miss,
      get(at.object),
      recordGet(d.objectTypeIdx, OBJECT_FIELD.flags),
      ...arrayLength(d, proofs, true),
      get(at.entry),
      set(at.lengthEntry),
      ...proofs.integerGuard(),
      ...proofs.integer(),
      tee(at.length),
      n(pushing ? 0x3fffffff : 0),
      { op: pushing ? "i32.ge_u" : "i32.le_s" },
      miss,
      ...mutation.body,
      { op: "value.from_object" },
      { op: "return" },
    ]),
  };
}

/** The slots every mutation has. Its own ones follow them. */
type MutationSlots = ProofSlots & Readonly<Record<"length" | "lengthEntry", number>>;

/** Leaves the last element, for a shift the first one, and shortens the array by one. */
function dropElement(
  d: Operands,
  kind: "pop" | "shift",
  indexKey: FuncHandle,
  slots: MutationSlots,
  { ownEntry, ownData }: Proofs,
  firstLocal: number,
): Definition {
  const { value, object, entry, length, lengthEntry } = slots;
  const last: NeutralInstr[] = [get(length), n(1), { op: "i32.sub" }];
  /** `answer` leaves the result and the last element's entry in `entry`. */
  const drop = (answer: readonly NeutralInstr[], move: readonly NeutralInstr[]): NeutralInstr[] => [
    ...answer,
    // A null value signals a miss, before anything changes.
    tee(value),
    { op: "object.is_null" },
    miss,
    get(entry),
    recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD.flags),
    n(flags.configurable),
    { op: "i32.and" },
    { op: "i32.eqz" },
    miss,
    ...move,
    // The old length already bounds every live index. Deleting its last entry
    // leaves no other index that shrinking by one has to visit.
    ...tombstoneOwnEntry(d, object, entry),
    get(lengthEntry),
    ...last,
    { op: "integer.box" },
    recordSet(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
    get(value),
  ];
  if (kind === "pop") return { locals: [], body: drop(ownData([...last, { op: "call", funcIdx: indexKey }]), []) };
  const { at: own, locals } = localSlotTable(firstLocal, {
    elements: { name: "elements", type: nullableRef(d.mapTypeIdx) },
    at: i32Local("at"),
  });
  const ownElement = [...ownEntry([get(own.at), { op: "call", funcIdx: indexKey }], true, object, 2), get(entry)];
  const { first, move } = shiftElements(d, { object, length, ...own }, ownElement);
  return { locals, body: drop(first, move) };
}

/**
 * (#8512) The elements of an array for a shift. `first` collects every index's entry, by `ownElement` of the index in
 * `at` (which misses for a hole, an accessor or a read-only element), and answers the first value; `move` then hands
 * each value to the entry before, with no second lookup. No step can run JS, so nothing changes before the last proof.
 */
function shiftElements(
  d: Operands,
  { object, length, elements, at }: { object: number; length: number; elements: number; at: number },
  ownElement: NeutralInstr[],
): { first: NeutralInstr[]; move: NeutralInstr[] } {
  const element = (offset: number): NeutralInstr[] => [
    get(elements),
    get(at),
    ...(offset ? [n(offset), { op: "i32.sub" } as const] : []),
    { op: "sequence.get", type: d.mapTypeIdx },
  ];
  const value = [d.entryTypeIdx, PROP_ENTRY_FIELD.value] as const;
  return {
    first: [
      // `length` is a property as well: a table with no more entries than elements has a hole, however long it is.
      get(object),
      recordGet(d.objectTypeIdx, OBJECT_FIELD.count),
      get(length),
      { op: "i32.le_s" },
      miss,
      get(length),
      { op: "sequence.new_default", type: d.mapTypeIdx },
      set(elements),
      n(0),
      set(at),
      ...counterLoopInstrs<NeutralInstr>({
        i: at,
        bound: [get(length)],
        body: [get(elements), get(at), ...ownElement, { op: "sequence.set", type: d.mapTypeIdx }],
      }),
      n(0),
      set(at),
      ...element(0),
      recordGet(...value),
    ],
    move: [
      n(1),
      set(at),
      ...counterLoopInstrs<NeutralInstr>({
        i: at,
        bound: [get(length)],
        body: [...element(1), ...element(0), recordGet(...value), recordSet(...value)],
      }),
    ],
  };
}

/** Appends `parameter 1`, and leaves the new length. */
function pushElement(
  d: Operands,
  mode: Push,
  indexKey: FuncHandle,
  { value, object, length, lengthEntry }: MutationSlots,
  { find }: Proofs,
  firstLocal: number,
): Definition {
  const { at, locals } = localSlotTable(firstLocal, {
    prototype: { name: "prototype", type: nullableRef(d.objectTypeIdx) },
    capacity: i32Local("capacity"),
    key: { name: "indexKey", type: { kind: "externref" } },
    load: i32Local("load"),
    sequence: i32Local("sequence"),
  });
  const { prototype, capacity, key, load, sequence } = at;
  const verifyParent = (child: number, prototypeGlobal: number): NeutralInstr[] => [
    get(child),
    recordGet(d.objectTypeIdx, OBJECT_FIELD.proto),
    { op: "global.get", index: prototypeGlobal },
    { op: "value.to_object" },
    objectAs(d.objectTypeIdx),
    tee(prototype),
    { op: "object.same" },
    { op: "i32.eqz" },
    miss,
    ...find(prototype, [get(key)]),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
  ];
  const body: NeutralInstr[] = [
    get(length),
    { op: "call", funcIdx: indexKey },
    set(key),
    ...verifyParent(object, mode.arrayPrototype),
    ...verifyParent(prototype, mode.objectPrototype),
    get(prototype),
    recordGet(d.objectTypeIdx, OBJECT_FIELD.proto),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
    // Existing Array indices are strictly below its length. Both inherited
    // probes passed and the receiver is extensible. Neither grow nor native
    // insertion runs JS, so no additional preflight or setter call is needed.
    ...buildOrdinaryObjectNewDataEntry(
      { objectTypeIdx: d.objectTypeIdx, objGrowIdx: mode.objGrowIdx, objInsertIdx: mode.objInsertIdx },
      { object, capacity, load, sequence },
      {
        key: [get(key)],
        value: [get(1), { op: "value.to_object" }],
        attributes: [n(flags.writable | flags.enumerable | flags.configurable)],
        // Rehashing may replace property cells. Refresh the live length before writing it.
        onGrow: [...find(object, d.lengthKey), set(lengthEntry)],
      },
    ),
    get(lengthEntry),
    get(length),
    n(1),
    { op: "i32.add" },
    { op: "integer.box" },
    tee(value),
    recordSet(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
    get(value),
  ];
  return { locals, body };
}
