// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import { REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED, type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { localGet as get, localSet as set, i32Const as n } from "./emit-idioms.js";
import { proveHashedOwnAbsence } from "./hashed-own-absence.js";
import { buildOrdinaryObjectNewDataEntry } from "./ordinary-object-descriptor-data.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { FROZEN_OBJECT, ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";
import { withPlaceForHash } from "./string-literal-bodies.js";

const empty = { kind: "empty" } as const;
/** A cut-out piece of a text has no place for its hash: the key becomes a string that keeps one. */
export function keepHashOfKey(
  index: number,
  d: Pick<BuiltinFunctionPrototypeOperands, "flatStringType" | "hashedStringType">,
  onPromotion: NeutralInstr[] = [],
): NeutralInstr[] {
  const key: NeutralInstr[] = [get(index), { op: "value.to_object" }];
  const layout = { nativeStrTypeIdx: d.flatStringType, hashedStrTypeIdx: d.hashedStringType };
  return [
    ...key,
    { op: "object.is", type: d.flatStringType },
    ...key,
    { op: "object.is", type: d.hashedStringType },
    { op: "i32.eqz" },
    { op: "i32.and" },
    {
      op: "if",
      blockType: empty,
      then: [
        ...withPlaceForHash(layout, [...key, { op: "object.as", type: d.flatStringType }]),
        { op: "value.from_object" },
        set(index),
        ...onPromotion,
      ],
    },
  ];
}

/** After an own miss, authenticate the same ordinary target and prove every live parent lacks the key.
 * Reaching a null link covers both accepted miss statuses of OrdinarySet. The target has no flag, so it is
 * extensible, no array and no typed array (its brand is a flag), and `excludeString` rules out a String wrapper: the
 * property (local 1) is new and allowed, and is inserted with its value (local 2). */
export function inheritedSetCheck(
  d: Pick<
    BuiltinFunctionPrototypeOperands,
    | "objectTypeIdx"
    | "mapTypeIdx"
    | "entryTypeIdx"
    | "hashedStringType"
    | "state"
    | "objInsertIdx"
    | "flatStringType"
    | "hashKey"
    | "objGrowIdx"
    | "freezesBuiltIns"
  >,
  stringWrapperType: TypeHandle | undefined,
  storage: number,
  entry: number,
  firstLocal: number,
  fullLookup: NeutralInstr[],
): BuiltinFunctionDefinition {
  const [cursor, hash, map, occupiedKey, occupiedHash, probe] = Array.from(
    { length: 6 },
    (_, index) => firstLocal + index,
  );
  const objectField = (fieldIdx: number): NeutralInstr => ({
    op: "record.get",
    type: d.objectTypeIdx,
    field: fieldIdx,
  });
  const insert: NeutralInstr[] = [
    get(storage),
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
    set(cursor),
    ...buildOrdinaryObjectNewDataEntry(
      d,
      { object: cursor, load: hash, capacity: occupiedHash, sequence: probe },
      {
        key: [get(1)],
        value: [get(2), { op: "value.to_object" }],
        attributes: [n(flags.writable | flags.enumerable | flags.configurable)],
      },
    ),
    n(1),
    { op: "return" },
  ];
  // A prototype with one of these flags has no other properties than its map's. (#9262) A frozen one, too.
  const plainFlags = flags.nullPrototype | (d.freezesBuiltIns ? FROZEN_OBJECT | REALM_BRAND.hardened : 0);
  const uncertain = (depth: number): PlainInstr => ({ op: "br_if", depth });
  const excludeString = (depth: number): NeutralInstr[] =>
    stringWrapperType === undefined
      ? []
      : [get(cursor), { op: "object.is", type: stringWrapperType }, uncertain(depth)];
  return {
    locals: [
      { name: "setCursor", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "setHash", type: { kind: "i32" } },
      { name: "setMap", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
      { name: "setOccupiedKey", type: { kind: "anyref" } },
      { name: "setOccupiedHash", type: { kind: "i32" } },
      { name: "setProbe", type: { kind: "i32" } },
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          {
            op: "block",
            blockType: empty,
            body: [
              { op: "global.get", index: d.state },
              n(BUILTIN_REALM_INITIALIZED),
              { op: "i32.ne" },
              uncertain(0),
              get(0),
              { op: "value.to_object" },
              { op: "object.is", type: d.objectTypeIdx },
              { op: "i32.eqz" },
              uncertain(0),
              get(0),
              { op: "value.to_object" },
              { op: "object.as", type: d.objectTypeIdx },
              { op: "local.tee", index: cursor },
              get(storage),
              { op: "value.to_object" },
              { op: "object.as", type: d.objectTypeIdx },
              { op: "object.same" },
              { op: "i32.eqz" },
              uncertain(0),
              get(cursor),
              objectField(OBJECT_FIELD.flags),
              uncertain(0),
              ...excludeString(0),
              // The absence check reads the field directly, so fill a new slot now.
              ...keepHashOfKey(1, d, [get(1), { op: "call", funcIdx: d.hashKey }, { op: "drop" }]),
              get(1),
              { op: "value.to_object" },
              { op: "object.is", type: d.hashedStringType },
              { op: "i32.eqz" },
              uncertain(0),
              get(1),
              { op: "value.to_object" },
              { op: "object.as", type: d.hashedStringType },
              { op: "record.get", type: d.hashedStringType, field: HASHED_STRING_HASH_FIELD },
              { op: "local.tee", index: hash },
              { op: "i32.eqz" },
              uncertain(0),
              get(cursor),
              objectField(OBJECT_FIELD.proto),
              { op: "local.tee", index: cursor },
              { op: "object.is_null" },
              uncertain(0),
              {
                op: "loop",
                blockType: empty,
                body: [
                  ...excludeString(1),
                  get(cursor),
                  objectField(OBJECT_FIELD.flags),
                  n(~plainFlags),
                  { op: "i32.and" },
                  uncertain(1),
                  get(cursor),
                  objectField(OBJECT_FIELD.props),
                  set(map),
                  get(hash),
                  set(probe),
                  proveHashedOwnAbsence(d, { entry, map, hash, occupiedKey, occupiedHash, probe }, 3),
                  get(cursor),
                  objectField(OBJECT_FIELD.proto),
                  { op: "local.tee", index: cursor },
                  { op: "object.is_null" },
                  { op: "if", blockType: empty, then: insert },
                  { op: "br", depth: 0 },
                ],
              },
            ],
          },
          ...fullLookup,
        ],
      },
    ],
  };
}
