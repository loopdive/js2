// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { orderedOwnKeys } from "./ordered-own-keys.js";
import { symbolStorageIsComplete } from "./symbol-realm-bodies.js";
import { detachMappedArgument } from "./mapped-argument-bodies.js";
import {
  moduleBindingDefineLocals,
  moduleBindingDescriptor,
  refuseModuleBindingAccessor,
  relaxModuleBindingDefine,
  whereModuleBinding,
} from "./module-namespace-bodies.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  buildBuiltinVectorCall,
  type BuiltinCallArguments,
  builtinFailure,
  builtinUndefined,
  hasSourceClosureLayout,
  type BuiltinFunctionBodyOperands,
  type BuiltinFunctionDefinition,
} from "./builtin-function-bodies.js";
import {
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  clearObjectFlag,
  storeOwnDataValue,
} from "./ordinary-object-descriptor-common.js";
import { BUILTIN_FIXED_FLAG, BUILTIN_GUARDED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { orProxyTest } from "./proxy-realm-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import type { DenseArrayTypes } from "./dense-array-bodies.js";
import { exposeFilling } from "./filling-array-bodies.js";
import { counterLoopInstrs, ifEmpty, isHeldObject, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { isHeldGlobalKey, mayHaveUnstoredKey } from "./global-key-bodies.js";

/**
 * What tells an own miss of a constructor held in part: (#9158) the own keys the realm left out, where all of its keys
 * are known, so that any other is a miss, and their hashes; else keys it is known to lack.
 */
export type OwnMissKeys<Key> =
  | { readonly leftOut: readonly Key[]; readonly hashes: readonly number[] }
  | { readonly lacked: readonly Key[] };
export interface BuiltinFunctionPropertyOperands extends BuiltinFunctionBodyOperands {
  readonly mappedArguments?: boolean;
  /** (#8162) Whether the program makes a module namespace object. */
  readonly moduleBindings?: boolean;
  readonly entryTypeIdx: number;
  readonly mapTypeIdx: number;
  readonly findOrdinary: FuncHandle;
  readonly findOwn: FuncHandle;
  readonly stringVirtualOwn?: FuncHandle;
  readonly sameValue: FuncHandle;
  /** Where the realm holds such an object (`buildHeldInPartMiss`), whether it is known to lack a key. */
  readonly heldInPartMiss?: FuncHandle;
  /**
   * The prototype and initial string shape of these ordinary, partially materialized realm objects are known; (#8138)
   * `whole`: a row that lists every own key (`NativeRealmIntrinsic.listsEveryOwnKey`) with none hidden, whose stored
   * keys are its own keys. (#8718) The global object's keys are its table's and its `keyState`'s, not `hiddenKeys`.
   */
  readonly partialObjectShapes: readonly {
    readonly singleton: number;
    /** The well-known keys that a miss in the storage proves absent: never there, or stored and deleted since. */
    readonly absentSymbolIds: readonly number[];
    readonly hiddenKeys: readonly NeutralInstr[][];
    readonly hiddenHashes: readonly number[];
    readonly whole?: true;
  }[];
  /** A key's array index as an i64, or -1. */
  readonly arrayIndex: FuncHandle;
  /** (#8536) The realm's arrays, whose elements may lie outside the table. */
  readonly arrays?: DenseArrayTypes & { readonly expose: FuncHandle };
  readonly propertyStringType: number;
  readonly propertySymbolType: number;
  /** Per constructor held in part, what tells an own miss of it. */
  readonly partialConstructors: readonly ({ readonly singleton: number } & OwnMissKeys<readonly NeutralInstr[]>)[];
  readonly defineData: FuncHandle;
  /** The ordinary object's insertion and growth, for a property that its caller proved absent and allowed. */
  readonly objInsertIdx: FuncHandle;
  readonly objGrowIdx: FuncHandle;
  readonly defineAccessor: FuncHandle;
  readonly keyBefore: FuncHandle;
  readonly writeOwn: FuncHandle;
  /** (#7739) Where the realm holds an identity-only or fixed row: the dispatch to its named abort. */
  readonly unmodelled?: FuncHandle;
}
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;
const nonnull = (index: number): NeutralInstr[] => [get(index), { op: "object.non_null" }];
function bag(d: BuiltinFunctionPropertyOperands): NeutralInstr[] {
  return [get(0), call(d.bag), { op: "value.to_object" }, { op: "object.as", type: d.objectTypeIdx }];
}
export function entryField(
  d: Pick<BuiltinFunctionPropertyOperands, "entryTypeIdx">,
  local: number,
  fieldIdx: number,
): NeutralInstr[] {
  return [...nonnull(local), { op: "record.get", type: d.entryTypeIdx, field: fieldIdx }];
}
/** (#7609) Whether the realm holds an ordinary object the catalog models only as an identity (the global object). */
const holdsIdentityOnlyObject = (d: Pick<BuiltinFunctionPropertyOperands, "objects">): boolean =>
  d.objects.some((object) => object.identityOnly);
type CatalogMark = "identityOnly" | "fixed" | "guarded";
/** Whether the realm holds an entry or (#7609, #7826) an object carrying the catalog mark `mark` ((#8150) objects only: `guarded`). */
const holdsMarked = (d: Pick<BuiltinFunctionPropertyOperands, "entries" | "objects">, mark: CatalogMark): boolean => {
  const rows: readonly { readonly [Mark in CatalogMark]?: unknown }[] = [...d.entries, ...d.objects];
  return rows.some((row) => row[mark]);
};
/** (#7350 B3a) Whether the realm holds an entry or (#7609) an object the catalog models only as an identity. */
const holdsIdentityOnly = (d: BuiltinFunctionPropertyOperands): boolean => holdsMarked(d, "identityOnly");
/** The run-time abort where the object `storage` pushes (a `$Object`) carries the mark `flag`. */
export const abortWhereMarked = (
  objectTypeIdx: number,
  storage: readonly NeutralInstr[],
  flag: number,
  onMarked: NeutralInstr[] = [{ op: "unreachable" }],
): NeutralInstr[] => [
  ...storage,
  { op: "record.get", type: objectTypeIdx, field: 4 },
  n(flag),
  { op: "i32.and" },
  { op: "if", blockType: empty, then: onMarked },
];
type EffectiveWriteOperands = Pick<
  BuiltinFunctionPropertyOperands,
  "entries" | "objects" | "objectTypeIdx" | "unmodelled" | "globalObject"
>;
/**
 * (#7580) The step before a write about to take effect on the storage `storage` pushes (a `$Object`): a function's
 * bag or (#7826) a plain object. On fixed storage (`BUILTIN_FIXED_FLAG`) it aborts: the Prepared path answers its
 * fixed properties without reading them, so no define, [[Set]] or delete may change one, whatever route reached the
 * object. (#8150) It clears the guard mark ({@link clearGuardMark}). Each emitted only where the realm holds such a
 * row. The written key is local 1 in every caller. `onHeld`: what stops a write that replaces a built-in others read;
 * (#9787) not every define does.
 */
export const beforeEffectiveWrite = (
  d: EffectiveWriteOperands,
  storage: readonly NeutralInstr[],
  onHeld: readonly NeutralInstr[] = abortOnHeldGlobalWrite(d, storage),
): NeutralInstr[] => [
  ...onHeld,
  ...(holdsMarked(d, "fixed")
    ? abortWhereMarked(d.objectTypeIdx, storage, BUILTIN_FIXED_FLAG, abortUnmodelledRow(d, storage))
    : []),
  ...clearGuardMark(d, storage),
];
/** (#8150) The guard mark (`BUILTIN_GUARDED_FLAG`) taken off the storage `storage` pushes, so that who relies on it asks the table. */
export const clearGuardMark = (
  d: Pick<EffectiveWriteOperands, "entries" | "objects" | "objectTypeIdx">,
  storage: readonly NeutralInstr[],
): NeutralInstr[] =>
  holdsMarked(d, "guarded")
    ? clearObjectFlag(d.objectTypeIdx, [...storage, { op: "value.from_object" }], BUILTIN_GUARDED_FLAG)
    : [];
/** `then` where the object `object` pushes (a `$Object`) is the held object in `global`. */
const whereObjectIs = (
  { objectTypeIdx }: Pick<BuiltinFunctionPropertyOperands, "objectTypeIdx">,
  object: readonly NeutralInstr[],
  global: number,
  then: NeutralInstr[],
): NeutralInstr[] => [
  ...object,
  { op: "global.get", index: global },
  { op: "value.to_object" },
  { op: "object.as", type: objectTypeIdx },
  { op: "object.same" },
  { op: "if", blockType: empty, then },
];
/**
 * (#8551) The abort of a write that would replace a built-in the global object holds, where some read
 * (`Map`) or call (`parseInt()`) of the bare name takes the realm's built-in without asking the object. `replaces`: turns
 * whether the key is such a one into whether the write replaces its value too, where not every write does.
 */
const abortOnHeldGlobalWrite = (
  d: EffectiveWriteOperands,
  storage: readonly NeutralInstr[],
  replaces: readonly NeutralInstr[] = [],
): NeutralInstr[] =>
  d.globalObject?.holdsNames
    ? whereObjectIs(d, storage, d.globalObject.object, [
        ...isHeldGlobalKey(d.globalObject, 1),
        ...replaces,
        { op: "if", blockType: empty, then: abortUnmodelledRow(d, storage) },
      ])
    : [];
/**
 * The named abort of the held identity-only object that `object` leaves, if it is one. (#7923) Its identity, not its
 * mark: an identity-only constructor's bag carries the mark too, but its extensibility and link are modelled, and the
 * own keys its catalog row omits are non-enumerable (a complete own-name query refuses it by `partialOwnNames`).
 */
const abortIfIdentityOnlyObject = (
  d: Pick<BuiltinFunctionPropertyOperands, "objects" | "objectTypeIdx">,
  object: readonly NeutralInstr[],
): NeutralInstr[] =>
  d.objects.flatMap(({ identityOnly, global, unmodelledAbort }): NeutralInstr[] =>
    identityOnly ? whereObjectIs(d, object, global, [call(unmodelledAbort!), { op: "unreachable" }]) : [],
  );
/**
 * (#7609) The seal of what the realm does not model of the ordinary object `object` leaves, beyond its own
 * properties: its own keys, its extensibility and its [[Prototype]] link. Emitted only where the realm holds an
 * identity-only object; the run-time abort unless `known` (run only on a marked object) branches out of the block
 * around it.
 */
export function abortIfUnmodelled(
  d: Pick<BuiltinFunctionPropertyOperands, "objects" | "objectTypeIdx">,
  object: readonly NeutralInstr[],
  known: readonly NeutralInstr[] = [],
): NeutralInstr[] {
  if (!holdsIdentityOnlyObject(d)) return [];
  const abort = abortIfIdentityOnlyObject(d, object);
  return abortWhereMarked(
    d.objectTypeIdx,
    object,
    BUILTIN_IDENTITY_ONLY_FLAG,
    known.length ? [{ op: "block", blockType: empty, body: [...known, ...abort] }] : abort,
  );
}
/** The branch out of the block around it where the object in `local` is one of `shapes`. */
export const branchIfShape = (
  local: number,
  shapes: BuiltinFunctionPropertyOperands["partialObjectShapes"],
): NeutralInstr[] =>
  shapes.flatMap(({ singleton }): NeutralInstr[] => [
    ...isHeldObject([get(local)], [{ op: "global.get", index: singleton }]),
    { op: "br_if", depth: 0 },
  ]);
export type StorageLookupOperands = Pick<
  BuiltinFunctionPropertyOperands,
  "objects" | "objectTypeIdx" | "entryTypeIdx" | "findOwn" | "findOrdinary" | "stringVirtualOwn"
> & { readonly stringWrapperType?: number };

/**
 * The caller already resolved this bag. Only a marked bag or an actual String wrapper
 * needs the kernel to authenticate missing keys or provide virtual index descriptors. (#8350) `owner` is the value whose
 * storage it is: the kernel knows a function's missing Symbols by the function, not by its bag.
 */
export function findInStorage(d: StorageLookupOperands, storage: number, key: number, owner = storage): NeutralInstr[] {
  const validated = [get(owner), get(key), call(d.findOwn)];
  const object = (): NeutralInstr[] => [
    get(storage),
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
  ];
  const ordinary = [...object(), get(key), call(d.findOrdinary)];
  if (d.stringVirtualOwn === undefined && !holdsIdentityOnlyObject(d)) return ordinary;
  const needsKernel: NeutralInstr[] = [
    ...object(),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
  ];
  if (d.stringVirtualOwn !== undefined) {
    if (d.stringWrapperType === undefined) return validated;
    needsKernel.push(
      get(storage),
      { op: "value.to_object" },
      { op: "object.is", type: d.stringWrapperType },
      { op: "i32.or" },
    );
  }
  return [
    ...needsKernel,
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      then: validated,
      else: ordinary,
    },
  ];
}
/**
 * (#7739) The abort of what the realm does not model of the identity-only or fixed storage (an `$Object`) `storage`
 * leaves: the kernel's dispatch to the named abort of the row it is (`buildUnmodelledDispatch`).
 */
export function abortUnmodelledRow(
  d: Pick<BuiltinFunctionPropertyOperands, "unmodelled">,
  storage: readonly NeutralInstr[],
): NeutralInstr[] {
  return [...storage, { op: "value.from_object" }, call(d.unmodelled!), { op: "unreachable" }];
}
/**
 * (#7739) `(storage) -> never`: the call of the named abort of the identity-only entry or object whose storage (its
 * bag, or itself) `storage` is, so a trap's innermost frame names the catalog row (`<realm>:builtins:unmodelled:<id>`).
 * The marks it serves are set on those rows alone; a realm with one row calls its abort directly.
 */
export function buildUnmodelledDispatch(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  const asObject: NeutralInstr[] = [{ op: "value.to_object" }, { op: "object.as", type: d.objectTypeIdx }];
  const rows = [
    ...d.entries.map(({ unmodelledAbort, singleton, typeIdx }) => ({
      abort: unmodelledAbort,
      storage: [
        { op: "global.get", index: singleton },
        { op: "object.non_null" },
        { op: "record.get", type: typeIdx, field: CLOSURE_BAG_FIELD_IDX },
      ] as NeutralInstr[],
    })),
    ...d.objects.map(({ unmodelledAbort, global }) => ({
      abort: unmodelledAbort,
      storage: [{ op: "global.get", index: global }] as NeutralInstr[],
    })),
  ].flatMap(({ abort, storage }) => (abort === undefined ? [] : [{ abort, storage }]));
  const dispatch: NeutralInstr[] =
    rows.length === 1
      ? [call(rows[0]!.abort)]
      : rows.flatMap(({ abort, storage }): NeutralInstr[] => [
          get(0),
          ...asObject,
          ...storage,
          ...asObject,
          { op: "object.same" },
          { op: "if", blockType: empty, then: [call(abort)] },
        ]);
  return { locals: [], body: [...dispatch, { op: "unreachable" }] };
}
const COMPARABLE: readonly NeutralInstr[] = [{ op: "value.to_object" }, { op: "object.as", type: COMPARABLE_OBJECT }];
/** `then` where the local `subject`, an object, is the object that `value` pushes. */
export const ifSameObject = (subject: number, value: readonly NeutralInstr[], then: NeutralInstr[]): NeutralInstr[] => [
  get(subject),
  ...COMPARABLE,
  ...structuredClone(value),
  ...COMPARABLE,
  { op: "object.same" },
  { op: "if", blockType: empty, then },
];
/** `matched` (which takes an i32) after each SameValue of the local `key` and one of `keys`. */
export const testEachKey = (
  sameValue: FuncHandle,
  key: number,
  keys: readonly (readonly NeutralInstr[])[],
  matched: readonly NeutralInstr[],
): NeutralInstr[] =>
  keys.flatMap((listed): NeutralInstr[] => [
    get(key),
    ...structuredClone(listed),
    call(sameValue),
    ...structuredClone(matched),
  ]);
/** Skip the trap only for a constructor's or a known shape's proven miss. */
function abortUnknownOwnMiss(d: BuiltinFunctionPropertyOperands, storage: readonly NeutralInstr[]): NeutralInstr[] {
  const proven = d.partialConstructors.flatMap(({ singleton, ...known }): NeutralInstr[] => [
    ...isHeldObject([get(0)], [{ op: "global.get", index: singleton }, { op: "value.from_object" }]),
    {
      op: "if",
      blockType: empty,
      then:
        "leftOut" in known
          ? [...testEachKey(d.sameValue, 1, known.leftOut, [{ op: "br_if", depth: 0 }]), { op: "br", depth: 1 }]
          : [
              // A realm builtin function has no initial indexed own properties. Its live bag has
              // already missed, so an index continues on the actual prototype, even after deletion.
              get(1),
              call(d.arrayIndex),
              { op: "i64.const", value: 0n },
              { op: "i64.ge_s" },
              { op: "br_if", depth: 1 },
              ...testEachKey(d.sameValue, 1, known.lacked, [{ op: "br_if", depth: 1 }]),
            ],
    },
  ]);
  const shapeMiss = d.partialObjectShapes.flatMap(({ singleton, hiddenKeys }): NeutralInstr[] => [
    ...isHeldObject([get(0)], [{ op: "global.get", index: singleton }]),
    {
      op: "if",
      blockType: empty,
      then: [
        get(1),
        { op: "value.to_object" },
        { op: "object.is", type: d.propertyStringType },
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
        ...(singleton === d.globalObject?.object
          ? [...mayHaveUnstoredKey(d.globalObject, 1), { op: "br_if", depth: 0 } satisfies NeutralInstr]
          : testEachKey(d.sameValue, 1, hiddenKeys, [{ op: "br_if", depth: 0 }])),
        { op: "br", depth: 1 },
      ],
    },
  ]);
  return abortWhereMarked(d.objectTypeIdx, storage, BUILTIN_IDENTITY_ONLY_FLAG, [
    {
      op: "block",
      blockType: empty,
      body: [
        ...symbolStorageIsComplete(d, 0, 1),
        { op: "br_if", depth: 0 },
        ...(d.heldInPartMiss === undefined
          ? []
          : [get(0), get(1), call(d.heldInPartMiss), { op: "br_if", depth: 0 } as const]),
        ...proven,
        ...shapeMiss,
        ...abortUnmodelledRow(d, storage),
      ],
    },
  ]);
}

/**
 * The own entry of `key` in the object's storage (a function's bag), or null. On an identity-only bag a miss is
 * unknown and aborts unless the full constructor catalog proves it. A stored entry precedes any virtual String entry.
 */
export function buildBuiltinFunctionFindOwn(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  const [entry, storage] = [2, 3];
  const search = [get(1), call(d.findOrdinary)];
  const guarded = holdsIdentityOnly(d);
  if (!guarded && d.stringVirtualOwn === undefined) return { locals: [], body: [...bag(d), ...search] };
  const onMiss = guarded ? abortUnknownOwnMiss(d, [get(storage)]) : [];
  if (d.stringVirtualOwn !== undefined) onMiss.push(get(storage), get(1), call(d.stringVirtualOwn), set(entry));
  return {
    locals: [
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "storage", type: { kind: "ref", typeIdx: d.objectTypeIdx } },
    ],
    body: [...bag(d), tee(storage), ...search, tee(entry), { op: "object.is_null" }, ifEmpty(onMiss), get(entry)],
  };
}
export function buildBuiltinFunctionHasOwn(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  return { locals: [], body: [get(0), get(1), call(d.findOwn), { op: "object.is_null" }, { op: "i32.eqz" }] };
}
/**
 * Returns the logical target, never its implementation bag. (#7350 B3a) Where the realm holds an identity-only entry,
 * the key is first looked up among the target's own properties, so a define with unknown presence aborts;
 * (#7580) any define on a fixed entry does.
 */
export function buildBuiltinFunctionDefine(
  d: BuiltinFunctionPropertyOperands,
  kind: "data" | "accessor" | "attributes",
): BuiltinFunctionDefinition {
  const count = kind === "accessor" ? 5 : kind === "data" ? 4 : 3;
  const bindings = d.moduleBindings === true && kind !== "attributes";
  const [value, word, entry, bits, getter, current] = [2, count - 1, count, count + 1, count + 2, count + 3];
  const local = { value, word, entry, bits, current };
  const givesValue: NeutralInstr[] = [
    n(0),
    { op: "i32.ne" },
    get(word),
    { op: "i32.trunc_f64_s" },
    n(flags.hasValue),
    { op: "i32.and" },
    n(0),
    { op: "i32.ne" },
    { op: "i32.and" },
  ];
  const onHeld = {
    data: abortOnHeldGlobalWrite(d, bag(d), givesValue),
    accessor: abortOnHeldGlobalWrite(d, bag(d)),
    attributes: [],
  }[kind];
  const adjustDefine = kind === "accessor" ? refuseModuleBindingAccessor : relaxModuleBindingDefine;
  return {
    locals: bindings ? moduleBindingDefineLocals(d.entryTypeIdx) : [],
    body: [
      ...(bindings ? adjustDefine(d, local, readModuleBinding(d, 0, entry, getter)) : []),
      ...beforeEffectiveWrite(d, bag(d), onHeld),
      ...(holdsIdentityOnly(d) ? [get(0), get(1), call(d.findOwn), { op: "drop" } as NeutralInstr] : []),
      get(0),
      call(d.bag),
      ...Array.from({ length: count - 1 }, (_, index) => get(index + 1)),
      call(kind === "data" ? d.defineData : kind === "accessor" ? d.defineAccessor : d.defineAttributes),
      get(0),
    ],
  };
}
/** Internal (status, value) ABI: 0 absent, 1 present (a getter has run, `buildAccessorCall`), and its value. */
export function buildBuiltinFunctionGetOwn(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  return {
    locals: [
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "getter", type: { kind: "externref" } },
    ],
    body: [
      get(0),
      get(1),
      call(d.findOwn),
      { op: "local.tee", index: 3 },
      { op: "object.is_null" },
      { op: "if", blockType: empty, then: [n(0), ...builtinUndefined(d), { op: "return" }] },
      ...buildBuiltinFunctionEntryGet(d, 3, 2, 4),
    ],
  };
}
/**
 * (#7354 O2) Call(`callee`, `receiver`, the locals `args`) of an accessor half, which ToPropertyDescriptor's IsCallable
 * left a built-in, a source closure or (#8602) a proxy, leaving the result: a built-in through the kernel's own call
 * (`buildBuiltinVectorCall`); any other through the program's dispatcher of that arity, or, without
 * `accessorCalls` (no source closure can be stored as a half: `realmAccessors`), the trap. `args`: the arguments and a
 * free externref local for their vector. The callee is program code: a caller must not use anything it computed about an
 * object before the call.
 */
export type AccessorCallOperands = Pick<
  BuiltinFunctionPropertyOperands,
  "match" | "entries" | "accessorCalls" | "proxyTypeIdx" | "newVector" | "push" | "vectorTypeIdx" | "callVector"
>;
export function buildAccessorCall(
  d: AccessorCallOperands,
  callee: number,
  receiver: number,
  args?: BuiltinCallArguments,
): NeutralInstr[] {
  const values = args?.values ?? [];
  const source = d.accessorCalls?.[values.length];
  return [
    get(callee),
    ...hasSourceClosureLayout(d),
    ...orProxyTest(callee, d.proxyTypeIdx),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: source ? [get(receiver), get(callee), ...values.flat(), call(source)] : [{ op: "unreachable" }],
      else: buildBuiltinVectorCall(d, [get(callee)], [get(receiver)], args),
    },
  ];
}
/** A live entry stops the search, even for undefined data or a getter-less accessor. */
export function buildBuiltinFunctionEntryGet(
  d: BuiltinFunctionPropertyOperands,
  entry: number,
  receiver: number,
  getter: number,
  foundStatus: () => readonly NeutralInstr[] = () => [n(1)],
): NeutralInstr[] {
  return [
    ...entryField(d, entry, 2),
    n(flags.accessor),
    { op: "i32.and" },
    {
      op: "if",
      blockType: empty,
      then: [
        ...entryField(d, entry, 4),
        { op: "value.from_object" },
        { op: "local.tee", index: getter },
        { op: "object.is_null" },
        { op: "if", blockType: empty, then: [...foundStatus(), ...builtinUndefined(d), { op: "return" }] },
        ...foundStatus(),
        ...buildAccessorCall(d, getter, receiver),
        { op: "return" },
      ],
    },
    ...foundStatus(),
    ...entryField(d, entry, 1),
    { op: "value.from_object" },
  ];
}
/** (#8162) The value of the exported binding whose entry is in `entry`: its getter's answer, or its throw. */
export function readModuleBinding(
  d: AccessorCallOperands & Pick<BuiltinFunctionPropertyOperands, "entryTypeIdx">,
  receiver: number,
  entry: number,
  getter: number,
): NeutralInstr[] {
  return [
    ...entryField(d, entry, PROP_ENTRY_FIELD.get),
    { op: "value.from_object" },
    set(getter),
    ...buildAccessorCall(d, getter, receiver),
  ];
}
/** Presence is returned independently from data undefined/null and absent accessor halves. */
export function buildBuiltinFunctionOwnDescriptor(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  const [entry, getter] = [2, 3];
  return {
    locals: [
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      ...(d.moduleBindings ? [{ name: "getter", type: { kind: "externref" } } as const] : []),
    ],
    body: [
      get(0),
      get(1),
      call(d.findOwn),
      { op: "local.tee", index: entry },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: empty,
        then: [n(0), n(0), ...builtinUndefined(d), ...builtinUndefined(d), ...builtinUndefined(d), { op: "return" }],
      },
      ...(d.moduleBindings
        ? whereModuleBinding(
            d.entryTypeIdx,
            entry,
            moduleBindingDescriptor(readModuleBinding(d, 0, entry, getter), () => builtinUndefined(d)),
          )
        : []),
      n(1),
      ...entryField(d, 2, 2),
      ...[1, 4, 5].flatMap((field): NeutralInstr[] => [...entryField(d, 2, field), { op: "value.from_object" }]),
    ],
  };
}
/** Remove an already verified configurable own entry from its live table. */
function tombstoneOwnEntry(
  d: Pick<BuiltinFunctionPropertyOperands, "objectTypeIdx" | "entryTypeIdx" | "mappedArguments">,
  object: number,
  entry: number,
): NeutralInstr[] {
  return [
    ...(d.mappedArguments ? detachMappedArgument(d.entryTypeIdx, entry) : []),
    ...nonnull(entry),
    ...entryField(d, entry, PROP_ENTRY_FIELD.flags),
    n(flags.tombstone),
    { op: "i32.or" },
    { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.flags },
    ...[PROP_ENTRY_FIELD.value, PROP_ENTRY_FIELD.get, PROP_ENTRY_FIELD.set].flatMap((fieldIdx): NeutralInstr[] => [
      ...nonnull(entry),
      { op: "object.null", type: flags.noneHeap },
      { op: "record.set", type: d.entryTypeIdx, field: fieldIdx },
    ]),
    ...nonnull(object),
    ...nonnull(object),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.count },
    n(1),
    { op: "i32.sub" },
    { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.count },
    ...nonnull(object),
    ...nonnull(object),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.tombstones },
    n(1),
    { op: "i32.add" },
    { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.tombstones },
  ];
}

/** On a miss, use the same presence check as {@link buildBuiltinFunctionFindOwn}. */
export function buildBuiltinFunctionDeleteOwn(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  const unknownMiss = holdsIdentityOnly(d) ? abortUnknownOwnMiss(d, nonnull(2)) : [];
  const deletableMiss: NeutralInstr[] =
    d.stringVirtualOwn === undefined
      ? [n(1)]
      : [...nonnull(2), get(1), call(d.stringVirtualOwn), { op: "object.is_null" }];
  return {
    locals: [
      { name: "bag", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
    ],
    body: [
      ...bag(d),
      { op: "local.tee", index: 2 },
      { op: "object.non_null" },
      get(1),
      call(d.findOrdinary),
      { op: "local.tee", index: 3 },
      { op: "object.is_null" },
      { op: "if", blockType: empty, then: [...unknownMiss, ...deletableMiss, { op: "return" }] },
      ...nonnull(2),
      { op: "record.get", type: d.objectTypeIdx, field: 4 },
      n(flags.sealed),
      { op: "i32.and" },
      ...entryField(d, 3, 2),
      n(flags.configurable),
      { op: "i32.and" },
      { op: "i32.eqz" },
      { op: "i32.or" },
      { op: "if", blockType: empty, then: [n(0), { op: "return" }] },
      ...beforeEffectiveWrite(d, bag(d)),
      ...tombstoneOwnEntry(d, 2, 3),
      n(1),
    ],
  };
}
/** An incomplete property table still owns [[Extensible]] when this realm allocated the exact receiver and its bag. */
function requireOwnedExtensibility(d: BuiltinFunctionPropertyOperands): NeutralInstr[] {
  const receivers: NeutralInstr[][] = [
    ...d.entries
      .filter((entry) => entry.identityOnly)
      .map(({ singleton }): NeutralInstr[] => [{ op: "global.get", index: singleton }, { op: "value.from_object" }]),
    // realmFamilyAllocation creates these ordinary objects directly. Wrapper allocation is delegated.
    ...d.objects
      .filter((object) => object.identityOnly && object.primitiveData === undefined)
      .map(({ global }): NeutralInstr[] => [{ op: "global.get", index: global }]),
  ];
  const matches = receivers.flatMap((receiver): NeutralInstr[] => [
    ...isHeldObject([get(0)], receiver),
    { op: "br_if", depth: 0 },
  ]);
  return abortWhereMarked(d.objectTypeIdx, bag(d), BUILTIN_IDENTITY_ONLY_FLAG, [
    { op: "block", blockType: empty, body: [...matches, { op: "unreachable" }] },
  ]);
}

export function buildBuiltinFunctionExtensibility(
  d: BuiltinFunctionPropertyOperands,
  prevent: boolean,
): BuiltinFunctionDefinition {
  const body: NeutralInstr[] = prevent
    ? [
        ...(d.arrays ? [...bag(d), call(d.arrays.expose)] : []),
        ...bag(d),
        ...bag(d),
        { op: "record.get", type: d.objectTypeIdx, field: 4 },
        n(flags.nonExtensible),
        { op: "i32.or" },
        { op: "record.set", type: d.objectTypeIdx, field: 4 },
        n(1),
      ]
    : [
        ...bag(d),
        { op: "record.get", type: d.objectTypeIdx, field: 4 },
        n(flags.nonExtensible),
        { op: "i32.and" },
        { op: "i32.eqz" },
      ];
  return { locals: [], body: [...requireOwnedExtensibility(d), ...body] };
}
/** Own data assignment only: 2 needs prototype [[Set]], 3 needs accessor invocation. */
export function buildBuiltinFunctionWriteOwn(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }],
    body: [
      get(0),
      get(1),
      call(d.findOwn),
      { op: "local.tee", index: 3 },
      { op: "object.is_null" },
      { op: "if", blockType: empty, then: [n(2), { op: "return" }] },
      ...entryField(d, 3, 2),
      n(flags.accessor),
      { op: "i32.and" },
      {
        op: "if",
        blockType: empty,
        then: [
          ...entryField(d, 3, 5),
          { op: "object.is_null" },
          { op: "if", blockType: { kind: "val", type: { kind: "i32" } }, then: [n(0)], else: [n(3)] },
          { op: "return" },
        ],
      },
      ...entryField(d, 3, 2),
      n(flags.writable),
      { op: "i32.and" },
      { op: "i32.eqz" },
      ...bag(d),
      { op: "record.get", type: d.objectTypeIdx, field: 4 },
      n(flags.frozen),
      { op: "i32.and" },
      { op: "i32.or" },
      { op: "if", blockType: empty, then: [n(0), { op: "return" }] },
      ...beforeEffectiveWrite(d, bag(d)),
      ...storeOwnDataValue(d.entryTypeIdx, 3, 2),
    ],
  };
}
export function buildBuiltinFunctionWriteOwnStrict(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  return {
    locals: [{ name: "status", type: { kind: "i32" } }],
    body: [
      get(0),
      get(1),
      get(2),
      call(d.writeOwn),
      { op: "local.tee", index: 3 },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: builtinFailure(d, 4) },
      get(3),
    ],
  };
}
/**
 * The receivers with own indices from 0 to `count` - 1 that their table does not hold: String objects, dense arrays and
 * (#8902) TypedArrays.
 */
export interface VirtualIndices {
  readonly indexKey: FuncHandle;
  readonly receivers: readonly { readonly typeIdx: number; readonly count: readonly NeutralInstr[] }[];
}

/**
 * The virtual indices precede the stored keys. All other keys use the same ordinary order, including
 * the full unsigned array-index domain and Symbols. An identity-only bag still has unknown keys unless (#8138) its
 * shape is whole: (#8045) only the `stored` list, which a caller completes itself (the for-in walk of the global
 * object), reads its stored ones.
 */
export function buildBuiltinFunctionOwnKeys(
  d: BuiltinFunctionPropertyOperands,
  virtual?: VirtualIndices,
  keys: "own" | "stored" = "own",
): BuiltinFunctionDefinition {
  const counter = (field: number): NeutralInstr[] => [...bag(d), { op: "record.get", type: d.objectTypeIdx, field }];
  const stored = orderedOwnKeys(d, virtual ? 7 : 6, {
    held: counter(OBJECT_FIELD.count),
    numbers: counter(OBJECT_FIELD.nextSeq),
  });
  const virtualPrefix: NeutralInstr[] = virtual
    ? [
        ...virtual.receivers.flatMap(({ typeIdx, count }): NeutralInstr[] => [
          ...bag(d),
          { op: "object.is", type: typeIdx },
          {
            op: "if",
            blockType: empty,
            then: [...bag(d), { op: "object.as", type: typeIdx }, ...count, set(6)],
          },
        ]),
        ...counterLoopInstrs<NeutralInstr>({
          i: 4,
          bound: [get(6)],
          body: [get(5), get(4), call(virtual.indexKey), call(d.push)],
        }),
      ]
    : [];
  const wholeShapes = d.partialObjectShapes.filter(({ whole }) => whole);
  return {
    locals: [
      { name: "map", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
      { name: "previous", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "candidate", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "cursor", type: { kind: "i32" } },
      { name: "result", type: { kind: "externref" } },
      ...(virtual ? [{ name: "virtualIndices", type: { kind: "i32" } } as const] : []),
      ...stored.locals,
    ],
    body: [
      ...(keys === "own" ? abortIfUnmodelled(d, bag(d), branchIfShape(0, wholeShapes)) : []),
      ...(d.arrays && virtual ? exposeFilling(d.arrays, bag(d)) : []),
      ...bag(d),
      { op: "record.get", type: d.objectTypeIdx, field: 1 },
      set(1),
      call(d.newVector),
      set(5),
      ...virtualPrefix,
      ...stored.body,
      get(5),
    ],
  };
}
