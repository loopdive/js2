// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import type { BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { entryField, holdsIdentityOnlyObject } from "./builtin-function-property-bodies.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const empty = { kind: "empty" } as const;

/** Read a live own data descriptor, or a parent data descriptor after proving the receiver lacks the key. */
export function buildHintedDataGet(
  d: BuiltinFunctionPrototypeOperands,
  entry: number,
  firstLocal: number,
  foundStatus: () => readonly Instr[],
): BuiltinFunctionDefinition {
  const { hashedStringType, stringWrapperType } = d;
  const [base, key, map, hash] = [firstLocal, firstLocal + 1, firstLocal + 2, firstLocal + 3];
  const occupiedKey = firstLocal + 4;
  const occupiedHash = firstLocal + 5;
  const probe = firstLocal + 6;
  const miss: Instr = { op: "br_if", depth: 0 };
  const mask = (): Instr[] => [get(map), { op: "array.len" }, n(1), { op: "i32.sub" }];
  const objectField = (fieldIdx: number): Instr[] => [
    get(base),
    { op: "ref.cast", typeIdx: d.objectTypeIdx },
    { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx },
  ];
  const rejectStringWrapper: Instr[] =
    stringWrapperType === undefined ? [] : [get(base), { op: "ref.test", typeIdx: stringWrapperType }, miss];
  const rejectIdentityOnly = (): Instr[] =>
    holdsIdentityOnlyObject(d)
      ? [...objectField(OBJECT_FIELD.flags), n(BUILTIN_IDENTITY_ONLY_FLAG), { op: "i32.and" }, miss]
      : [];
  const returnHintedData = (): Instr => ({
    op: "block",
    blockType: empty,
    body: [
      get(map),
      ...buildObjectHintedIndex(hashedStringType, key, mask()),
      { op: "array.get", typeIdx: d.mapTypeIdx },
      { op: "local.tee", index: entry },
      { op: "ref.is_null" },
      miss,
      ...entryField(d, entry, PROP_ENTRY_FIELD.flags),
      n(flags.accessor | flags.tombstone),
      { op: "i32.and" },
      miss,
      ...buildExactObjectKeyMatch(d.entryTypeIdx, entry, key),
      { op: "i32.eqz" },
      miss,
      ...foundStatus(),
      ...entryField(d, entry, PROP_ENTRY_FIELD.value),
      { op: "extern.convert_any" },
      { op: "return" },
    ],
  });
  return {
    locals: [
      { name: "hintObject", type: { kind: "anyref" } },
      { name: "hintKey", type: { kind: "anyref" } },
      { name: "hintMap", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
      { name: "cachedHash", type: { kind: "i32" } },
      { name: "occupiedKey", type: { kind: "anyref" } },
      { name: "occupiedHash", type: { kind: "i32" } },
      { name: "probe", type: { kind: "i32" } },
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          { op: "global.get", index: d.state },
          n(2),
          { op: "i32.ne" },
          miss,
          get(0),
          { op: "any.convert_extern" },
          { op: "local.tee", index: base },
          { op: "ref.test", typeIdx: d.objectTypeIdx },
          { op: "i32.eqz" },
          miss,
          get(1),
          { op: "any.convert_extern" },
          { op: "local.tee", index: key },
          { op: "ref.test", typeIdx: hashedStringType },
          { op: "i32.eqz" },
          miss,
          ...rejectIdentityOnly(),
          ...objectField(OBJECT_FIELD.props),
          set(map),
          returnHintedData(),
          // String [[GetOwnProperty]] checks stored own descriptors before virtual indices.
          // An exact live data hit is final. A table miss cannot prove the property absent.
          ...rejectStringWrapper,
          get(key),
          { op: "ref.cast", typeIdx: hashedStringType },
          { op: "struct.get", typeIdx: hashedStringType, fieldIdx: HASHED_STRING_HASH_FIELD },
          { op: "local.tee", index: hash },
          { op: "i32.eqz" },
          miss,
          // A null slot ends the receiver's linear probe chain. Only skip an
          // occupied slot if its cached string hash proves the key differs.
          get(hash),
          set(probe),
          {
            op: "block",
            blockType: empty,
            body: [
              {
                op: "loop",
                blockType: empty,
                body: [
                  get(map),
                  get(probe),
                  ...mask(),
                  { op: "i32.and" },
                  { op: "array.get", typeIdx: d.mapTypeIdx },
                  { op: "local.tee", index: entry },
                  { op: "ref.is_null" },
                  { op: "br_if", depth: 1 },
                  get(probe),
                  get(hash),
                  n(8),
                  { op: "i32.add" },
                  { op: "i32.eq" },
                  { op: "br_if", depth: 2 },
                  ...entryField(d, entry, PROP_ENTRY_FIELD.key),
                  { op: "local.tee", index: occupiedKey },
                  { op: "ref.test", typeIdx: hashedStringType },
                  { op: "i32.eqz" },
                  { op: "br_if", depth: 2 },
                  get(occupiedKey),
                  { op: "ref.cast", typeIdx: hashedStringType },
                  { op: "struct.get", typeIdx: hashedStringType, fieldIdx: HASHED_STRING_HASH_FIELD },
                  { op: "local.tee", index: occupiedHash },
                  { op: "i32.eqz" },
                  { op: "br_if", depth: 2 },
                  get(hash),
                  get(occupiedHash),
                  { op: "i32.eq" },
                  { op: "br_if", depth: 2 },
                  get(probe),
                  n(1),
                  { op: "i32.add" },
                  set(probe),
                  { op: "br", depth: 0 },
                ],
              },
            ],
          },
          ...objectField(OBJECT_FIELD.proto),
          { op: "local.tee", index: base },
          { op: "ref.is_null" },
          miss,
          ...rejectStringWrapper,
          ...rejectIdentityOnly(),
          ...objectField(OBJECT_FIELD.props),
          set(map),
          returnHintedData(),
        ],
      },
    ],
  };
}
