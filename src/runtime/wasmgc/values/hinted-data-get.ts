// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import {
  BUILTIN_REALM_INITIALIZED,
  branchOnBuiltinMetadata,
  type BuiltinFunctionDefinition,
} from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { entryField, holdsIdentityOnlyObject } from "./builtin-function-property-bodies.js";
import { f64Const, i32Const as n, localGet as get, localSet as set } from "./emit-idioms.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { proveHashedOwnAbsence } from "./hashed-own-absence.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags, testBrand } from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

const empty = { kind: "empty" } as const;

/** Read a live own data descriptor, or a parent data descriptor after proving the receiver lacks the key. */
export function buildHintedDataGet(
  d: BuiltinFunctionPrototypeOperands,
  entry: number,
  firstLocal: number,
  foundStatus: () => readonly Instr[],
  sourceClosurePrototypeOnly = false,
): BuiltinFunctionDefinition {
  const { hashedStringType, stringWrapperType, elementKey } = d;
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
  const rejectStringWrapper = (): Instr[] =>
    stringWrapperType === undefined ? [] : [get(base), { op: "ref.test", typeIdx: stringWrapperType }, miss];
  // (#8782) An element key is never in a TypedArray's storage, so its absence there proves nothing.
  const rejectElementKey = (): Instr[] =>
    elementKey === undefined
      ? []
      : [
          get(base),
          { op: "ref.test", typeIdx: elementKey.bufferTypeIdx },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "i32" } },
            then: [get(0), get(1), { op: "call", funcIdx: elementKey.key }, f64Const(-2), { op: "f64.ne" }],
            else: [n(0)],
          },
          miss,
        ];
  const rejectIdentityOnly = (): Instr[] => [
    ...objectField(OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
    miss,
  ];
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
  const ready = (): Instr[] => [
    { op: "global.get", index: d.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
  ];
  const checkedKey = (): Instr[] => [
    get(1),
    { op: "any.convert_extern" },
    { op: "local.tee", index: key },
    { op: "ref.test", typeIdx: hashedStringType },
    { op: "i32.eqz" },
    miss,
  ];
  const readTable = (): Instr[] => [...objectField(OBJECT_FIELD.props), set(map), returnHintedData()];
  // A hint miss does not establish absence. Only an unoccupied slot after known
  // unequal hashes admits a read from the parent.
  const requireAbsent = (): Instr[] => [
    get(key),
    { op: "ref.cast", typeIdx: hashedStringType },
    { op: "struct.get", typeIdx: hashedStringType, fieldIdx: HASHED_STRING_HASH_FIELD },
    { op: "local.tee", index: hash },
    { op: "i32.eqz" },
    miss,
    get(hash),
    set(probe),
    proveHashedOwnAbsence(
      d,
      { entry, map, hash, occupiedKey, occupiedHash, probe },
      2,
      sourceClosurePrototypeOnly ? 1 : 8,
    ),
  ];
  const ordinary: Instr = {
    op: "block",
    blockType: empty,
    body: [
      ...ready(),
      get(0),
      { op: "any.convert_extern" },
      { op: "local.tee", index: base },
      { op: "ref.test", typeIdx: d.objectTypeIdx },
      { op: "i32.eqz" },
      miss,
      ...checkedKey(),
      ...(holdsIdentityOnlyObject(d) ? rejectIdentityOnly() : []),
      ...readTable(),
      // A string wrapper might have a virtual own index, even on an empty-table miss.
      ...rejectStringWrapper(),
      ...rejectElementKey(),
      ...requireAbsent(),
      ...objectField(OBJECT_FIELD.proto),
      { op: "local.tee", index: base },
      { op: "ref.is_null" },
      miss,
      ...rejectStringWrapper(),
      // An identity-only parent may have unknown keys. Accept only a live data hit.
      ...readTable(),
    ],
  };
  const body: Instr[] = sourceClosurePrototypeOnly ? [] : [ordinary];
  const parent = d.entries[0];
  if (parent?.behavior === "function-prototype") {
    // Source closures store own properties in a bag. Its null prototype is not
    // the closure's implicit Function.prototype, whose bag must be read live.
    const bag = (typeIdx: number, readOwn: boolean): Instr[] => [
      { op: "struct.get", typeIdx, fieldIdx: CLOSURE_BAG_FIELD_IDX },
      { op: "any.convert_extern" },
      { op: "local.tee", index: base },
      { op: "ref.test", typeIdx: d.objectTypeIdx },
      { op: "i32.eqz" },
      miss,
      ...rejectIdentityOnly(),
      ...(readOwn
        ? readTable()
        : [
            ...objectField(OBJECT_FIELD.props),
            { op: "local.tee", index: map } as const,
            { op: "ref.is_null" } as const,
            miss,
            get(map),
            { op: "array.len" } as const,
            { op: "i32.eqz" } as const,
            miss,
          ]),
    ];
    body.push({
      op: "block",
      blockType: empty,
      body: [
        get(0),
        { op: "any.convert_extern" },
        { op: "local.tee", index: base },
        { op: "ref.test", typeIdx: d.rootTypeIdx },
        { op: "i32.eqz" },
        miss,
        ...ready(),
        ...checkedKey(),
        ...branchOnBuiltinMetadata(d, base),
        get(base),
        { op: "ref.cast", typeIdx: d.rootTypeIdx },
        ...bag(d.rootTypeIdx, !sourceClosurePrototypeOnly),
        // (#8121) A generator function's parent is %GeneratorFunction.prototype%, not Function.prototype: the lookup's.
        ...(d.generatorFunctionPrototype !== undefined
          ? [...testBrand(objectField(OBJECT_FIELD.flags), REALM_BRAND.generatorFunction), miss]
          : []),
        // (#8167) Nor is a derived class's constructor's, its heritage: the full lookup walks there.
        ...(d.derivedConstructorBag !== undefined
          ? [get(base), { op: "ref.test", typeIdx: d.derivedConstructorBag } as const, miss]
          : []),
        ...requireAbsent(),
        { op: "global.get", index: parent.singleton },
        ...bag(parent.typeIdx, true),
      ],
    });
  }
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
    body,
  };
}

/** Check only the live Function.prototype bag, after ruling out an own shadow. */
export function buildSourceClosurePrototypeDataRead(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  const hint = buildHintedDataGet(d, 2, 3, () => [], true);
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }, ...hint.locals],
    body: [...hint.body, { op: "ref.null.extern" }],
  };
}
