// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import { REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED, type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { proveHashedOwnAbsence } from "./hashed-own-absence.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { FROZEN_OBJECT, ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

const empty = { kind: "empty" } as const;
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });

/** After an own miss, authenticate the same ordinary target and prove every live parent lacks the key.
 * Reaching a null link covers both accepted miss statuses of OrdinarySet. The descriptor definition still
 * owns allocation, extensibility, insertion order and table growth. */
export function inheritedSetCheck(
  d: Pick<
    BuiltinFunctionPrototypeOperands,
    "objectTypeIdx" | "mapTypeIdx" | "entryTypeIdx" | "hashedStringType" | "state" | "freezesBuiltIns"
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
                  { op: "br_if", depth: 2 },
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
