// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import {
  BUILTIN_REALM_INITIALIZED,
  builtinUndefined,
  branchOnBuiltinWhere,
  branchOnForgedBuiltin,
  type BuiltinFunctionDefinition,
  isForgedBuiltin,
} from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { entryField } from "./builtin-function-property-bodies.js";
import {
  asEq,
  f64Const,
  i32Const as n,
  ifEmpty,
  isHeldObject,
  localGet as get,
  localSet as set,
} from "./emit-idioms.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { ROOT_MISS } from "./kernel-get-body.js";
import { proveHashedOwnAbsence } from "./hashed-own-absence.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags, testBrand } from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

const empty = { kind: "empty" } as const;
const call = (funcIdx: FuncHandle): NeutralInstr => ({ op: "call", funcIdx });

type EmitStatus = (code?: number) => readonly NeutralInstr[];

/** What is asked of one object: its live data, or the proof that it has no such key. A doubt leaves the enclosing block. */
function hintedReadSteps(
  d: BuiltinFunctionPrototypeOperands,
  entry: number,
  firstLocal: number,
  emitStatus: EmitStatus,
) {
  const { hashedStringType, stringWrapperType, elementKey } = d;
  const [base, key, map, hash] = [firstLocal, firstLocal + 1, firstLocal + 2, firstLocal + 3];
  const occupiedKey = firstLocal + 4;
  const occupiedHash = firstLocal + 5;
  const probe = firstLocal + 6;
  const parentOf = firstLocal + 7;
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const mask = (): NeutralInstr[] => [get(map), { op: "sequence.length" }, n(1), { op: "i32.sub" }];
  const objectField = (fieldIdx: number): NeutralInstr[] => [
    get(base),
    { op: "object.as", type: d.objectTypeIdx },
    { op: "record.get", type: d.objectTypeIdx, field: fieldIdx },
  ];
  const rejectStringWrapper = (): NeutralInstr[] =>
    stringWrapperType === undefined ? [] : [get(base), { op: "object.is", type: stringWrapperType }, miss];
  const rejectElement = (): NeutralInstr[] =>
    d.arrays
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
            then: [
              get(base),
              { op: "value.from_object" },
              get(1),
              { op: "call", funcIdx: elementKey.key },
              f64Const(-2),
              { op: "f64.ne" },
            ],
            else: [n(0)],
          },
          miss,
        ];
  const isIdentityOnly = (): NeutralInstr[] => [
    ...objectField(OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
  ];
  /** `holder` is the value whose properties the object in `base` holds: a function, whose bag that is, or the object. */
  const rejectIdentityOnly = (
    holder: readonly NeutralInstr[] = [get(base), { op: "value.from_object" }],
  ): NeutralInstr[] => [
    ...isIdentityOnly(),
    ...(d.heldInPartMiss === undefined
      ? [miss]
      : [ifEmpty([...holder, get(1), call(d.heldInPartMiss), { op: "i32.eqz" }, { op: "br_if", depth: 1 }])]),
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
      ...emitStatus(1),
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
    proveHashedOwnAbsence(d, { entry, map, hash, occupiedKey, occupiedHash, probe }, 2),
  ];
  /** Leaves, unless the table of the object in `base` proves that it has no such key. */
  const requireOwnMiss = (): NeutralInstr[] => [
    // An identity-only object may have unknown keys, and one stands for a proxy that is a parent (#9401): its live data
    // hits count, its misses only where the key is known to be none of those it has.
    ...rejectIdentityOnly(),
    // A string wrapper and an array might have the own index, even on an empty-table miss. Today's callers ask
    // `js.object.has` first, which moves an array's elements into its table; this Get does not rely on that.
    ...rejectStringWrapper(),
    ...rejectElement(),
    ...rejectElementKey(),
    ...requireAbsent(),
  ];
  const goUp = (atEnd: NeutralInstr[]): NeutralInstr[] => [
    ...objectField(OBJECT_FIELD.proto),
    { op: "local.tee", index: parentOf },
    { op: "object.is_null" },
    ...atEnd,
    get(parentOf),
    set(base),
  ];
  return {
    base,
    map,
    miss,
    objectField,
    ready,
    checkedKey,
    readTable,
    isIdentityOnly,
    rejectIdentityOnly,
    requireAbsent,
    requireOwnMiss,
    goUp,
  };
}

type ReadSteps = ReturnType<typeof hintedReadSteps>;

/** No object up to the realm's Object.prototype has the key. */
const answerMiss = (d: BuiltinFunctionPrototypeOperands, emitStatus: EmitStatus): NeutralInstr[] => [
  ...emitStatus(ROOT_MISS),
  ...builtinUndefined(d),
  { op: "return" },
];

/** Reads from the object in `base` up, or proves a miss in all of the chain up to the realm's Object.prototype. */
function upTheChain(
  d: BuiltinFunctionPrototypeOperands,
  { base, readTable, requireOwnMiss, goUp }: ReadSteps,
  emitStatus: EmitStatus,
): NeutralInstr {
  // Only the realm's Object.prototype ends a chain. Another object without a parent may have one elsewhere.
  const answerAtRoot: NeutralInstr = ifEmpty([
    get(base),
    { op: "object.as", type: d.objectTypeIdx },
    ...asEq({ op: "global.get", index: d.objectPrototype }),
    { op: "object.same" },
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    ...answerMiss(d, emitStatus),
  ]);
  // The way out of the inner block ends the loop, which leaves the read to the lookup.
  return {
    op: "loop",
    blockType: empty,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [...readTable(), ...requireOwnMiss(), ...goUp([answerAtRoot]), { op: "br", depth: 1 }],
      },
    ],
  };
}

/**
 * Reads an ordinary object. Most reads end at it or its parent, so it is asked before the loop and its parent in the
 * first pass: a branch of its own is foreseen better.
 */
function readObject(d: BuiltinFunctionPrototypeOperands, steps: ReadSteps, emitStatus: EmitStatus): NeutralInstr {
  const { base, miss } = steps;
  return {
    op: "block",
    blockType: empty,
    body: [
      ...steps.ready(),
      get(0),
      { op: "value.to_object" },
      { op: "local.tee", index: base },
      { op: "object.is", type: d.objectTypeIdx },
      { op: "i32.eqz" },
      miss,
      ...steps.checkedKey(),
      ...steps.readTable(),
      ...steps.requireOwnMiss(),
      ...steps.goUp([miss]),
      upTheChain(d, steps, emitStatus),
    ],
  };
}

/** Reads a function's own bag and up its chain, or only the live data of Function.prototype. */
function readClosure(
  d: BuiltinFunctionPrototypeOperands,
  steps: ReadSteps,
  parent: BuiltinFunctionPrototypeOperands["entries"][number],
  emitStatus: EmitStatus,
  closurePrototypeOnly: boolean,
): NeutralInstr {
  const {
    base,
    map,
    miss,
    objectField,
    ready,
    checkedKey,
    readTable,
    isIdentityOnly,
    rejectIdentityOnly,
    requireAbsent,
  } = steps;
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
  // (#9593) An authentic builtin's parent counts where it is %Function.prototype% (`hasOwnProperty.call`).
  const functionPrototype = [{ op: "global.get", index: parent.singleton }, { op: "value.from_object" }] as const;
  const hasOtherParent = [
    ...isHeldObject([get(0), call(d.getPrototypeOf)], functionPrototype),
    { op: "i32.eqz" } as const,
  ];
  // The read of Function.prototype alone keeps the plain test, which `source-closure-call-proof.ts` recognises.
  const rejectPartOfBag = (): NeutralInstr[] =>
    closurePrototypeOnly ? [...isIdentityOnly(), miss] : rejectIdentityOnly([get(0)]);
  const root = { op: "global.get", index: d.objectPrototype } as const;
  // Function.prototype's own parent is the root, unless the program changed it.
  const pastFunctionPrototype = (): NeutralInstr[] => [
    ...rejectIdentityOnly(functionPrototype),
    ...requireAbsent(),
    ...isHeldObject([...functionPrototype, call(d.getPrototypeOf)], [root]),
    { op: "i32.eqz" },
    miss,
    root,
    { op: "value.to_object" },
    set(base),
    ...readTable(),
    ...rejectIdentityOnly(),
    ...requireAbsent(),
    ...answerMiss(d, emitStatus),
  ];
  return {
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
      // Only the parent's data counts: the test of the builtin decides about both at once, before the bag is read.
      ...(closurePrototypeOnly
        ? branchOnBuiltinWhere(d, base, [...isForgedBuiltin(d, base), ...hasOtherParent, { op: "i32.or" }])
        : branchOnForgedBuiltin(d, base)),
      get(base),
      { op: "object.as", type: d.rootTypeIdx },
      ...bag(d.rootTypeIdx, !closurePrototypeOnly),
      ...(d.entries.some(({ identityOnly }) => identityOnly) ? rejectPartOfBag() : []),
      // (#8121) A generator function's parent is %GeneratorFunction.prototype%, not Function.prototype: the lookup's.
      ...(d.generatorFunctionPrototype !== undefined
        ? [...testBrand(objectField(OBJECT_FIELD.flags), REALM_BRAND.generatorFunction), miss]
        : []),
      // (#8167) Nor is a derived class's constructor's, its heritage, nor (#9020) a changed one: the full lookup walks there.
      ...(d.derivedConstructorBag !== undefined
        ? [get(base), { op: "object.is", type: d.derivedConstructorBag } as const, miss]
        : []),
      // An authentic builtin's own data counts like a source closure's.
      ...(closurePrototypeOnly
        ? []
        : [get(0), { op: "value.to_object" } as const, set(base), ...branchOnBuiltinWhere(d, base, hasOtherParent)]),
      ...requireAbsent(),
      { op: "global.get", index: parent.singleton },
      ...bag(parent.typeIdx, true),
      ...(closurePrototypeOnly ? [] : pastFunctionPrototype()),
    ],
  };
}

/** Read live data of the receiver or up its chain, or prove a miss in all of it up to the realm's Object.prototype. */
export function buildHintedDataGet(
  d: BuiltinFunctionPrototypeOperands,
  entry: number,
  firstLocal: number,
  emitStatus: EmitStatus,
  closurePrototypeOnly = false,
): BuiltinFunctionDefinition {
  const steps = hintedReadSteps(d, entry, firstLocal, emitStatus);
  const body = closurePrototypeOnly ? [] : [readObject(d, steps, emitStatus)];
  const parent = d.entries[0];
  if (parent?.behavior === "function-prototype" && !d.makesRealms) {
    body.push(readClosure(d, steps, parent, emitStatus, closurePrototypeOnly));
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
      { name: "parentObject", type: { kind: "anyref" } },
    ],
    body,
  };
}

/** Check only the live Function.prototype bag, after ruling out an own shadow. */
export function buildClosurePrototypeDataRead(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  const hint = buildHintedDataGet(d, 2, 3, () => [], true);
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }, ...hint.locals],
    body: [...hint.body, { op: "value.null" }],
  };
}
