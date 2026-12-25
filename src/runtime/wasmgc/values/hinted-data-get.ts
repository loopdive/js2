// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import {
  BUILTIN_REALM_INITIALIZED,
  branchOnBuiltinWhere,
  branchOnForgedBuiltin,
  type BuiltinFunctionDefinition,
} from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { entryField, holdsIdentityOnlyObject } from "./builtin-function-property-bodies.js";
import { f64Const, i32Const as n, ifEmpty, isHeldObject, localGet as get, localSet as set } from "./emit-idioms.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { proveHashedOwnAbsence } from "./hashed-own-absence.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags, testBrand } from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

const empty = { kind: "empty" } as const;
const call = (funcIdx: FuncHandle): NeutralInstr => ({ op: "call", funcIdx });

/** Read a live own data descriptor, or a parent data descriptor after proving the receiver lacks the key. */
export function buildHintedDataGet(
  d: BuiltinFunctionPrototypeOperands,
  entry: number,
  firstLocal: number,
  foundStatus: () => readonly NeutralInstr[],
  sourceClosurePrototypeOnly = false,
): BuiltinFunctionDefinition {
  const { hashedStringType, stringWrapperType, elementKey } = d;
  const [base, key, map, hash] = [firstLocal, firstLocal + 1, firstLocal + 2, firstLocal + 3];
  const occupiedKey = firstLocal + 4;
  const occupiedHash = firstLocal + 5;
  const probe = firstLocal + 6;
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const mask = (): NeutralInstr[] => [get(map), { op: "sequence.length" }, n(1), { op: "i32.sub" }];
  const objectField = (fieldIdx: number): NeutralInstr[] => [
    get(base),
    { op: "object.as", type: d.objectTypeIdx },
    { op: "record.get", type: d.objectTypeIdx, field: fieldIdx },
  ];
  const rejectStringWrapper = (): NeutralInstr[] =>
    stringWrapperType === undefined ? [] : [get(base), { op: "object.is", type: stringWrapperType }, miss];
  const rejectElement: NeutralInstr[] = d.arrays
    ? [
        get(base),
        { op: "object.is", type: d.arrays.arrayTypeIdx },
        ifEmpty([
          get(1),
          { op: "call", funcIdx: d.arrayIndex },
          { op: "i64.const", value: 0n },
          { op: "i64.ge_s" },
          { op: "br_if", depth: 1 },
        ]),
      ]
    : [];
  // (#8782) An element key is never in a TypedArray's storage, so its absence there proves nothing.
  const rejectElementKey = (): NeutralInstr[] =>
    elementKey === undefined
      ? []
      : [
          get(base),
          { op: "object.is", type: elementKey.bufferTypeIdx },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "i32" } },
            then: [get(0), get(1), { op: "call", funcIdx: elementKey.key }, f64Const(-2), { op: "f64.ne" }],
            else: [n(0)],
          },
          miss,
        ];
  const rejectIdentityOnly = (): NeutralInstr[] => [
    ...objectField(OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
    miss,
  ];
  const returnHintedData = (): NeutralInstr => ({
    op: "block",
    blockType: empty,
    body: [
      get(map),
      ...buildObjectHintedIndex(hashedStringType, key, mask()),
      { op: "sequence.get", type: d.mapTypeIdx },
      { op: "local.tee", index: entry },
      { op: "object.is_null" },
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
      { op: "value.from_object" },
      { op: "return" },
    ],
  });
  const ready = (): NeutralInstr[] => [
    { op: "global.get", index: d.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
  ];
  const checkedKey = (): NeutralInstr[] => [
    get(1),
    { op: "value.to_object" },
    { op: "local.tee", index: key },
    { op: "object.is", type: hashedStringType },
    { op: "i32.eqz" },
    miss,
  ];
  const readTable = (): NeutralInstr[] => [...objectField(OBJECT_FIELD.props), set(map), returnHintedData()];
  // A hint miss does not establish absence. Only an unoccupied slot after known
  // unequal hashes admits a read from the parent.
  const requireAbsent = (): NeutralInstr[] => [
    get(key),
    { op: "object.as", type: hashedStringType },
    { op: "record.get", type: hashedStringType, field: HASHED_STRING_HASH_FIELD },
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
  const ordinary: NeutralInstr = {
    op: "block",
    blockType: empty,
    body: [
      ...ready(),
      get(0),
      { op: "value.to_object" },
      { op: "local.tee", index: base },
      { op: "object.is", type: d.objectTypeIdx },
      { op: "i32.eqz" },
      miss,
      ...checkedKey(),
      ...readTable(),
      // An identity-only object may have unknown keys: its live data hits count, its misses do not.
      ...(holdsIdentityOnlyObject(d) ? rejectIdentityOnly() : []),
      // A string wrapper and an array might have the own index, even on an empty-table miss. Today's callers ask
      // `js.object.has` first, which moves an array's elements into its table; this Get does not rely on that.
      ...rejectStringWrapper(),
      ...rejectElement,
      ...rejectElementKey(),
      ...requireAbsent(),
      ...objectField(OBJECT_FIELD.proto),
      { op: "local.tee", index: base },
      { op: "object.is_null" },
      miss,
      ...rejectStringWrapper(),
      // Here too only a live data hit counts.
      ...readTable(),
    ],
  };
  const body: NeutralInstr[] = sourceClosurePrototypeOnly ? [] : [ordinary];
  const parent = d.entries[0];
  if (parent?.behavior === "function-prototype") {
    // Source closures store own properties in a bag. Its null prototype is not
    // the closure's implicit Function.prototype, whose bag must be read live.
    const bag = (typeIdx: number, readOwn: boolean): NeutralInstr[] => [
      { op: "record.get", type: typeIdx, field: CLOSURE_BAG_FIELD_IDX },
      { op: "value.to_object" },
      { op: "local.tee", index: base },
      { op: "object.is", type: d.objectTypeIdx },
      { op: "i32.eqz" },
      miss,
      ...(readOwn
        ? readTable()
        : [
            ...objectField(OBJECT_FIELD.props),
            { op: "local.tee", index: map } as const,
            { op: "object.is_null" } as const,
            miss,
            get(map),
            { op: "sequence.length" } as const,
            { op: "i32.eqz" } as const,
            miss,
          ]),
    ];
    body.push({
      op: "block",
      blockType: empty,
      body: [
        get(0),
        { op: "value.to_object" },
        { op: "local.tee", index: base },
        { op: "object.is", type: d.rootTypeIdx },
        { op: "i32.eqz" },
        miss,
        ...ready(),
        ...checkedKey(),
        ...branchOnForgedBuiltin(d, base),
        get(base),
        { op: "object.as", type: d.rootTypeIdx },
        ...bag(d.rootTypeIdx, !sourceClosurePrototypeOnly),
        // (#8121) A generator function's parent is %GeneratorFunction.prototype%, not Function.prototype: the lookup's.
        ...(d.generatorFunctionPrototype !== undefined
          ? [...testBrand(objectField(OBJECT_FIELD.flags), REALM_BRAND.generatorFunction), miss]
          : []),
        // (#8167) Nor is a derived class's constructor's, its heritage, nor (#9020) a changed one: the full lookup walks there.
        ...(d.derivedConstructorBag !== undefined
          ? [get(base), { op: "object.is", type: d.derivedConstructorBag } as const, miss]
          : []),
        // An authentic builtin's own data counts like a source closure's. (#9593) So does its parent, where that is
        // %Function.prototype% and the realm knows all the builtin's keys (`hasOwnProperty.call`).
        get(0),
        { op: "value.to_object" },
        set(base),
        ...branchOnBuiltinWhere(d, base, [
          ...isHeldObject([get(0), call(d.getPrototypeOf)], [{ op: "global.get", index: parent.singleton }]),
          { op: "i32.eqz" },
          ...(d.entries.some(({ identityOnly }) => identityOnly)
            ? ([
                get(0),
                call(d.bag),
                { op: "value.to_object" },
                { op: "object.as", type: d.objectTypeIdx },
                { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
                n(BUILTIN_IDENTITY_ONLY_FLAG),
                { op: "i32.and" },
                { op: "i32.or" },
              ] as const)
            : []),
        ]),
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
    body: [...hint.body, { op: "value.null" }],
  };
}
