// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, type PlainInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { counterLoopInstrs } from "./emit-idioms.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { BUILTIN_FIXED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { tombstoneOwnEntry } from "./builtin-function-property-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  testBrand,
} from "./ordinary-object-descriptor-common.js";

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const miss: NeutralInstr = { op: "br_if", depth: 0 };

type Operands = Pick<
  BuiltinFunctionPrototypeOperands,
  "state" | "objectTypeIdx" | "entryTypeIdx" | "mapTypeIdx" | "findOrdinary" | "lengthKey"
>;

type Push = { kind: "push"; arrayPrototype: number; objectPrototype: number; defineData: FuncHandle };
type TailMode = { kind: "read" | "pop" | "shift" | "index" | "field" } | Push;

/** Read or mutate the tail, or (#8512) take the first element, after proving the live Array descriptors. */
export function buildArrayTail(
  d: Operands,
  indexKey: FuncHandle,
  mode: TailMode,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const popping = mode.kind === "pop";
  const shifting = mode.kind === "shift";
  const pushing = mode.kind === "push";
  const reading = mode.kind === "read";
  const first = popping || shifting ? 1 : 2;
  const [value, object, entry, length, lengthEntry, prototype, map, key] = [
    first,
    first + 1,
    first + 2,
    first + 3,
    first + 4,
    first + 5,
    first + 6,
    first + 7,
  ];
  const [elements, at] = [prototype, map];
  const index = [get(length), n(1), { op: "i32.sub" }] satisfies NeutralInstr[];
  const objectField = (fieldIdx: number): NeutralInstr => ({
    op: "record.get",
    type: d.objectTypeIdx,
    field: fieldIdx,
  });
  const entryField = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: d.entryTypeIdx, field: fieldIdx });
  const objectGuard: NeutralInstr[] = [
    tee(value),
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.eqz" },
    miss,
    get(value),
    { op: "object.as", type: d.objectTypeIdx },
    tee(object),
    objectField(OBJECT_FIELD.flags),
  ];
  const find = (owner: number, property: readonly NeutralInstr[]): NeutralInstr[] => [
    get(owner),
    { op: "object.non_null" },
    ...property,
    { op: "call", funcIdx: d.findOrdinary },
  ];
  const ownEntry = (property: readonly NeutralInstr[], writable: boolean, missDepth = 0): NeutralInstr[] => [
    ...find(object, property),
    tee(entry),
    { op: "object.is_null" },
    { op: "br_if", depth: missDepth },
    ...maskOwnDataEntryFlags(d.entryTypeIdx, entry, writable),
    ...(writable ? [n(flags.writable), { op: "i32.ne" } as const] : []),
    { op: "br_if", depth: missDepth },
  ];
  const ownData = (property: readonly NeutralInstr[], writable = false): NeutralInstr[] => [
    ...ownEntry(property, writable),
    get(entry),
    entryField(PROP_ENTRY_FIELD.value),
  ];
  const guardedReceiver: NeutralInstr[] = [
    { op: "global.get", index: d.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(0),
    { op: "value.to_object" },
    ...objectGuard,
  ];
  const readLocals: LocalDef[] = [
    { name: "value", type: { kind: "anyref" } },
    { name: "object", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
    { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
  ];
  if (mode.kind === "index" || mode.kind === "field") {
    // Look up only the current own descriptor. A hole, accessor, JS null or
    // other failed proof leaves this single Get to the ordinary path.
    const indexed = mode.kind === "index";
    const checkedKey: NeutralInstr[] = indexed
      ? [
          // Saturation cannot trap. Round-trip excludes fractional, negative,
          // infinite and NaN keys, while either signed zero denotes "0".
          get(1),
          { op: "i32.trunc_sat_f64_u" },
          tee(length),
          { op: "f64.convert_i32_u" },
          get(1),
          { op: "f64.ne" },
          miss,
          get(length),
          n(-1),
          { op: "i32.eq" },
          miss,
          get(length),
          { op: "call", funcIdx: indexKey },
        ]
      : [get(1)];
    return {
      locals: indexed ? [...readLocals, { name: "index", type: { kind: "i32" } }] : readLocals,
      body: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            ...guardedReceiver,
            // No flag at all but an array's brand.
            n(indexed ? flags.arrayExotic : 0),
            { op: "i32.ne" },
            miss,
            ...ownData(checkedKey),
            { op: "value.from_object" },
            { op: "return" },
          ],
        },
        { op: "value.null" },
      ],
    };
  }
  /** After `answer` leaves the result and the last element's entry in `entry`: `move`, then drop that element. */
  const dropLast = (answer: readonly NeutralInstr[], move: readonly NeutralInstr[]): NeutralInstr[] => [
    ...answer,
    tee(value),
    { op: "object.is_null" },
    miss,
    get(entry),
    entryField(PROP_ENTRY_FIELD.flags),
    n(flags.configurable),
    { op: "i32.and" },
    { op: "i32.eqz" },
    miss,
    ...move,
    // The old length already bounds every live index. Deleting its last entry
    // leaves no other index that shrinking by one has to visit.
    ...tombstoneOwnEntry(d, object, entry),
    get(lengthEntry),
    ...index,
    { op: "integer.box" },
    { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
    get(value),
  ];
  const removed = (): NeutralInstr[] => {
    if (!shifting) return dropLast(ownData([...index, { op: "call", funcIdx: indexKey }]), []);
    const ownElement = [...ownEntry([get(at), { op: "call", funcIdx: indexKey }], true, 2), get(entry)];
    const { first, move } = shiftElements(d, { object, length, elements, at }, ownElement);
    return dropLast(first, move);
  };
  return {
    locals: [
      ...readLocals,
      { name: "length", type: { kind: "i32" } },
      ...(!reading ? [{ name: "lengthEntry", type: { kind: "ref_null" as const, typeIdx: d.entryTypeIdx } }] : []),
      ...(pushing
        ? [
            { name: "prototype", type: { kind: "ref_null" as const, typeIdx: d.objectTypeIdx } },
            { name: "map", type: { kind: "ref_null" as const, typeIdx: d.mapTypeIdx } },
            { name: "indexKey", type: { kind: "externref" as const } },
          ]
        : []),
      ...(shifting
        ? [
            { name: "elements", type: { kind: "ref_null" as const, typeIdx: d.mapTypeIdx } },
            { name: "at", type: { kind: "i32" as const } },
          ]
        : []),
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...guardedReceiver,
          ...(reading
            ? [miss, ...ownData([get(1)]), ...objectGuard]
            : [
                n(flags.sealed | BUILTIN_FIXED_FLAG | BUILTIN_IDENTITY_ONLY_FLAG | (pushing ? flags.nonExtensible : 0)),
                { op: "i32.and" } as const,
                miss,
                get(object),
                objectField(OBJECT_FIELD.flags),
              ]),
          ...testBrand([], flags.arrayExotic),
          { op: "i32.eqz" },
          miss,
          ...ownData(d.lengthKey, !reading),
          ...(!reading ? [get(entry), set(lengthEntry)] : []),
          tee(value),
          { op: "object.is", type: SMALL_INTEGER },
          { op: "i32.eqz" },
          miss,
          get(value),
          { op: "object.as", type: SMALL_INTEGER },
          { op: "integer.unbox" },
          tee(length),
          n(pushing ? 0x3fffffff : 0),
          { op: pushing ? "i32.ge_u" : "i32.le_s" },
          miss,
          ...(pushing
            ? buildPushTail(
                d,
                mode,
                indexKey,
                { value, object, length, lengthEntry, prototype, map, key },
                objectField,
                find,
              )
            : reading
              ? ownData([...index, { op: "call", funcIdx: indexKey }])
              : removed()),
          // A null value signals a miss; the pop arm checks it before mutating.
          { op: "value.from_object" },
          { op: "return" },
        ],
      },
      { op: "value.null" },
    ],
  };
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
  const value = { type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value };
  return {
    first: [
      // `length` is a property as well: a table with no more entries than elements has a hole, however long it is.
      get(object),
      { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.count },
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
      { op: "record.get", ...value },
    ],
    move: [
      n(1),
      set(at),
      ...counterLoopInstrs<NeutralInstr>({
        i: at,
        bound: [get(length)],
        body: [...element(1), ...element(0), { op: "record.get", ...value }, { op: "record.set", ...value }],
      }),
    ],
  };
}

function buildPushTail(
  d: Operands,
  mode: Push,
  indexKey: FuncHandle,
  {
    value,
    object,
    length,
    lengthEntry,
    prototype,
    map,
    key,
  }: {
    value: number;
    object: number;
    length: number;
    lengthEntry: number;
    prototype: number;
    map: number;
    key: number;
  },
  objectField: (field: number) => NeutralInstr,
  find: (owner: number, property: readonly NeutralInstr[]) => NeutralInstr[],
): NeutralInstr[] {
  const verifyParent = (child: number, prototypeGlobal: number): NeutralInstr[] => [
    get(child),
    objectField(OBJECT_FIELD.proto),
    { op: "global.get", index: prototypeGlobal },
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
    tee(prototype),
    { op: "object.same" },
    { op: "i32.eqz" },
    miss,
    ...find(prototype, [get(key)]),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
  ];
  return [
    get(length),
    { op: "call", funcIdx: indexKey },
    set(key),
    ...verifyParent(object, mode.arrayPrototype),
    ...verifyParent(prototype, mode.objectPrototype),
    get(prototype),
    objectField(OBJECT_FIELD.proto),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
    // Existing Array indices are strictly below its length. With the
    // live prototype chain checked, this Set creates an own data entry.
    get(object),
    objectField(OBJECT_FIELD.props),
    set(map),
    get(object),
    { op: "value.from_object" },
    get(key),
    get(1),
    { op: "f64.const", value: FULL_DATA_DESCRIPTOR },
    { op: "call", funcIdx: mode.defineData },
    { op: "drop" },
    get(object),
    objectField(OBJECT_FIELD.props),
    get(map),
    { op: "object.same" },
    { op: "i32.eqz" },
    // Rehashing re-creates entries. The old length still exists and
    // remains writable, since neither the insert nor the grow runs JS.
    { op: "if", blockType: { kind: "empty" }, then: [...find(object, d.lengthKey), set(lengthEntry)] },
    get(lengthEntry),
    get(length),
    n(1),
    { op: "i32.add" },
    { op: "integer.box" },
    tee(value),
    { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
    get(value),
  ];
}
