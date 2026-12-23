// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { symbolStorageIsComplete } from "./symbol-realm-bodies.js";
import { detachMappedArgument } from "./mapped-argument-bodies.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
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
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";

export interface BuiltinFunctionPropertyOperands extends BuiltinFunctionBodyOperands {
  readonly mappedArguments?: boolean;
  readonly entryTypeIdx: number;
  readonly mapTypeIdx: number;
  readonly findOrdinary: FuncHandle;
  readonly findOwn: FuncHandle;
  readonly stringVirtualOwn?: FuncHandle;
  readonly sameValue: FuncHandle;
  /**
   * The prototype and initial string shape of these ordinary, partially materialized realm objects are known; (#8138)
   * `whole`: a row that lists every own key (`NativeRealmIntrinsic.listsEveryOwnKey`) with none hidden, whose stored
   * keys are its own keys.
   */
  readonly partialObjectShapes: readonly {
    readonly singleton: number;
    /** A well-known key proven absent initially. Live descriptors take precedence. */
    readonly absentSymbolId?: number;
    readonly hiddenKeys: readonly NeutralInstr[][];
    readonly whole?: true;
  }[];
  /** A key's array index as an i64, or -1. */
  readonly arrayIndex: FuncHandle;
  readonly propertyStringType: number;
  readonly propertySymbolType: number;
  readonly provenOwnMisses: readonly {
    readonly singleton: number;
    readonly keys: readonly (readonly NeutralInstr[])[];
  }[];
  readonly defineData: FuncHandle;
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
export const holdsIdentityOnlyObject = (d: Pick<BuiltinFunctionPropertyOperands, "objects">): boolean =>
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
/**
 * (#7580) The step before a write about to take effect on the storage `storage` pushes (a `$Object`): a function's
 * bag or (#7826) a plain object. On fixed storage (`BUILTIN_FIXED_FLAG`) it aborts: the Prepared path answers its
 * fixed properties without reading them, so no define, [[Set]] or delete may change one, whatever route reached the
 * object. (#8150) It clears the guard mark (`BUILTIN_GUARDED_FLAG`), so the RegExp VM's gate sees the change. Each
 * emitted only where the realm holds such a row.
 */
export const beforeEffectiveWrite = (
  d: Pick<BuiltinFunctionPropertyOperands, "entries" | "objects" | "objectTypeIdx" | "unmodelled">,
  storage: readonly NeutralInstr[],
): NeutralInstr[] => [
  ...(holdsMarked(d, "fixed")
    ? abortWhereMarked(d.objectTypeIdx, storage, BUILTIN_FIXED_FLAG, abortUnmodelledRow(d, storage))
    : []),
  ...(holdsMarked(d, "guarded")
    ? clearObjectFlag(d.objectTypeIdx, [...storage, { op: "value.from_object" }], BUILTIN_GUARDED_FLAG)
    : []),
];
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
    identityOnly
      ? [
          ...object,
          { op: "global.get", index: global },
          { op: "value.to_object" },
          { op: "object.as", type: d.objectTypeIdx },
          { op: "object.same" },
          { op: "if", blockType: empty, then: [call(unmodelledAbort!), { op: "unreachable" }] },
        ]
      : [],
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
/** (#8138) The branch out of the block around it where the object in `local` is a partial shape seeded whole. */
const branchIfWholeShape = (
  d: Pick<BuiltinFunctionPropertyOperands, "partialObjectShapes" | "sameValue">,
  local: number,
): NeutralInstr[] =>
  d.partialObjectShapes.flatMap(({ singleton, whole }): NeutralInstr[] =>
    whole ? [get(local), { op: "global.get", index: singleton }, call(d.sameValue), { op: "br_if", depth: 0 }] : [],
  );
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
function abortUnmodelledRow(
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
/**
 * `then` where SameValue holds of the local `subject` and the value `value` pushes. (#7692) With {@link testEachKey},
 * the test of a listed (object, key) pair the proven own misses and the realm's unheld keys share.
 */
export const ifSameValue = (
  sameValue: FuncHandle,
  subject: number,
  value: readonly NeutralInstr[],
  then: NeutralInstr[],
): NeutralInstr[] => [get(subject), ...structuredClone(value), call(sameValue), { op: "if", blockType: empty, then }];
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
/**
 * (#8045) The global object a for-in can walk (`globalEnumeration`), where the realm holds it: its storage global, its
 * declared keys, and the hidden keys it does not store (storage answers a stored one, which a script can delete).
 */
export function enumeratedGlobal(d: Pick<BuiltinFunctionPropertyOperands, "objects">) {
  const object = d.objects.find(({ globalEnumeration }) => globalEnumeration);
  if (!object) return undefined;
  const { declared, hidden } = object.globalEnumeration!;
  const stored = new Set(object.properties.map(({ key }) => key));
  return { global: object.global, declared, hidden: hidden.filter((name) => !stored.has(name)) };
}
/**
 * (#8414) `declared` or `hidden` where the object in local 0 is the enumerated global object and the key in local 1 is
 * one it has whatever its storage says: a declaration's (enumerable) or a realm global's (not enumerable). No program
 * changes either answer: a declaration's property is not configurable, and a delete or define of a key the storage
 * lacks aborts.
 */
export function unstoredGlobalKey(
  d: Pick<BuiltinFunctionPropertyOperands, "objects" | "sameValue" | "text">,
  declared: NeutralInstr[],
  hidden: NeutralInstr[],
): NeutralInstr[] {
  const enumerated = enumeratedGlobal(d);
  if (!enumerated) return [];
  const where = (keys: readonly string[], then: NeutralInstr[]) =>
    testEachKey(d.sameValue, 1, keys.map(d.text), [{ op: "if", blockType: empty, then }]);
  return ifSameValue(
    d.sameValue,
    0,
    [{ op: "global.get", index: enumerated.global }],
    [...where(enumerated.declared, declared), ...where(enumerated.hidden, hidden)],
  );
}
/**
 * (#7372 slice 3) Branch out of the `depth`-th enclosing block where the object in local `storage` is the global
 * object and the key in local `key` is one only a write of an undeclared name creates: no realm property of that name
 * exists on the object or its chain.
 */
export function createdKeyMiss(
  d: Pick<BuiltinFunctionPropertyOperands, "objects" | "sameValue" | "text">,
  storage: number,
  key: number,
  depth: number,
): NeutralInstr[] {
  return d.objects.flatMap(({ global: object, createdProperties }): NeutralInstr[] =>
    createdProperties
      ? [
          get(storage),
          { op: "global.get", index: object },
          call(d.sameValue),
          {
            op: "if",
            blockType: empty,
            then: createdProperties.flatMap((name): NeutralInstr[] => [
              get(key),
              ...d.text(name),
              call(d.sameValue),
              { op: "br_if", depth: depth + 1 },
            ]),
          },
        ]
      : [],
  );
}
/** Skip the trap only for a proven (constructor singleton, own-missing key) pair or a created key. */
function abortUnknownOwnMiss(d: BuiltinFunctionPropertyOperands, storage: readonly NeutralInstr[]): NeutralInstr[] {
  const created = createdKeyMiss(d, 0, 1, 0);
  const proven = d.provenOwnMisses.flatMap(({ singleton, keys }): NeutralInstr[] => [
    get(0),
    { op: "global.get", index: singleton },
    { op: "value.from_object" },
    call(d.sameValue),
    {
      op: "if",
      blockType: empty,
      // A realm builtin function has no initial indexed own properties. Its live bag has
      // already missed, so an index continues on the actual prototype, even after deletion.
      then: [
        get(1),
        call(d.arrayIndex),
        { op: "i64.const", value: 0n },
        { op: "i64.ge_s" },
        { op: "br_if", depth: 1 },
        ...keys.flatMap((key): NeutralInstr[] => [
          get(1),
          ...structuredClone(key),
          call(d.sameValue),
          { op: "br_if", depth: 1 },
        ]),
      ],
    },
  ]);
  // A configurable, explicitly seeded Symbol is known absent after deletion. Match both the singleton and key. Other
  // well-known Symbols may be omitted. A function's storage is complete for every Symbol (`symbolStorageIsComplete`).
  const deletedSymbols = d.objects.flatMap(({ identityOnly, global, properties }): NeutralInstr[] => {
    if (!identityOnly || d.boxFamilySymbol === undefined) return [];
    const keys = properties.flatMap(({ key, configurable }): NeutralInstr[] =>
      typeof key === "number" && configurable
        ? [get(1), n(key), call(d.boxFamilySymbol!), call(d.sameValue), { op: "br_if", depth: 1 }]
        : [],
    );
    return keys.length
      ? [get(0), { op: "global.get", index: global }, call(d.sameValue), { op: "if", blockType: empty, then: keys }]
      : [];
  });
  const stringMiss = d.partialObjectShapes.flatMap(({ singleton, hiddenKeys }): NeutralInstr[] => [
    get(0),
    { op: "global.get", index: singleton },
    call(d.sameValue),
    {
      op: "if",
      blockType: empty,
      then: [
        get(1),
        { op: "value.to_object" },
        { op: "object.is", type: d.propertyStringType },
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
        ...hiddenKeys.flatMap((key): NeutralInstr[] => [get(1), ...key, call(d.sameValue), { op: "br_if", depth: 0 }]),
        { op: "br", depth: 1 },
      ],
    },
  ]);
  const shapeMiss = [...deletedSymbols, ...stringMiss];
  return abortWhereMarked(d.objectTypeIdx, storage, BUILTIN_IDENTITY_ONLY_FLAG, [
    {
      op: "block",
      blockType: empty,
      body: [
        ...symbolStorageIsComplete(d, 0, 1),
        { op: "br_if", depth: 0 },
        ...proven,
        ...created,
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
  const findStored = [...bag(d), get(1), call(d.findOrdinary)];
  const guarded = holdsIdentityOnly(d);
  if (!guarded && d.stringVirtualOwn === undefined) return { locals: [], body: findStored };
  const onMiss: NeutralInstr[] = guarded ? abortUnknownOwnMiss(d, bag(d)) : [];
  const entry = 2;
  if (d.stringVirtualOwn !== undefined) onMiss.push(...bag(d), get(1), call(d.stringVirtualOwn), set(entry));
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }],
    body: [
      ...findStored,
      { op: "local.tee", index: entry },
      { op: "object.is_null" },
      { op: "if", blockType: empty, then: onMiss },
      get(entry),
    ],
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
  return {
    locals: [],
    body: [
      ...beforeEffectiveWrite(d, bag(d)),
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
 * left a built-in or a source closure, leaving the result: a built-in through the kernel's own call
 * (`buildBuiltinVectorCall`); a source closure through the program's dispatcher of that arity, or, without
 * `accessorCalls` (no source closure can be stored as a half: `realmAccessors`), the trap. `args`: the arguments and a
 * free externref local for their vector. The callee is program code: a caller must not use anything it computed about an
 * object before the call.
 */
export type AccessorCallOperands = Pick<
  BuiltinFunctionPropertyOperands,
  "match" | "entries" | "accessorCalls" | "newVector" | "push" | "vectorTypeIdx" | "callVector"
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
/** Presence is returned independently from data undefined/null and absent accessor halves. */
export function buildBuiltinFunctionOwnDescriptor(d: BuiltinFunctionPropertyOperands): BuiltinFunctionDefinition {
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }],
    body: [
      get(0),
      get(1),
      call(d.findOwn),
      { op: "local.tee", index: 2 },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: empty,
        then: [n(0), n(0), ...builtinUndefined(d), ...builtinUndefined(d), ...builtinUndefined(d), { op: "return" }],
      },
      n(1),
      ...entryField(d, 2, 2),
      ...[1, 4, 5].flatMap((field): NeutralInstr[] => [...entryField(d, 2, field), { op: "value.from_object" }]),
    ],
  };
}
/** Remove an already verified configurable own entry from its live table. */
export function tombstoneOwnEntry(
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
    get(0),
    ...receiver,
    call(d.sameValue),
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
  const guard = prevent ? abortIfUnmodelled(d, bag(d)) : requireOwnedExtensibility(d);
  return { locals: [], body: [...guard, ...body] };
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
 * String's virtual indices precede its stored keys. All other keys use the same ordinary order, including
 * the full unsigned array-index domain and Symbols. An identity-only bag still has unknown keys unless (#8138) its
 * shape is whole: (#8045) only the `stored` list, which a caller completes itself (the for-in walk of the global
 * object), reads its stored ones.
 */
export function buildBuiltinFunctionOwnKeys(
  d: BuiltinFunctionPropertyOperands,
  stringKeys?: { readonly wrapperTypeIdx: number; readonly anyStrTypeIdx: number; readonly indexKey: FuncHandle },
  keys: "own" | "stored" = "own",
): BuiltinFunctionDefinition {
  const order = (left: number, right: number): NeutralInstr[] => [
    ...nonnull(left),
    ...nonnull(right),
    call(d.keyBefore),
  ];
  const virtualPrefix: NeutralInstr[] =
    stringKeys === undefined
      ? []
      : [
          ...bag(d),
          { op: "object.is", type: stringKeys.wrapperTypeIdx },
          {
            op: "if",
            blockType: empty,
            then: [
              ...bag(d),
              { op: "object.as", type: stringKeys.wrapperTypeIdx },
              { op: "record.get", type: stringKeys.wrapperTypeIdx, field: d.firstSlot },
              { op: "record.get", type: stringKeys.anyStrTypeIdx, field: 0 },
              set(7),
              {
                op: "block",
                blockType: empty,
                body: [
                  {
                    op: "loop",
                    blockType: empty,
                    body: [
                      get(5),
                      get(7),
                      { op: "i32.ge_u" },
                      { op: "br_if", depth: 1 },
                      get(6),
                      get(5),
                      call(stringKeys.indexKey),
                      call(d.push),
                      get(5),
                      n(1),
                      { op: "i32.add" },
                      set(5),
                      { op: "br", depth: 0 },
                    ],
                  },
                ],
              },
            ],
          },
        ];
  return {
    locals: [
      { name: "map", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
      { name: "previous", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "candidate", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "best", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "cursor", type: { kind: "i32" } },
      { name: "result", type: { kind: "externref" } },
      ...(stringKeys ? [{ name: "stringLength", type: { kind: "i32" } } as const] : []),
    ],
    body: [
      ...(keys === "own" ? abortIfUnmodelled(d, bag(d), branchIfWholeShape(d, 0)) : []),
      ...bag(d),
      { op: "record.get", type: d.objectTypeIdx, field: 1 },
      set(1),
      call(d.newVector),
      set(6),
      ...virtualPrefix,
      {
        op: "block",
        blockType: empty,
        body: [
          {
            op: "loop",
            blockType: empty,
            body: [
              { op: "object.null", type: d.entryTypeIdx },
              set(4),
              n(0),
              set(5),
              {
                op: "block",
                blockType: empty,
                body: [
                  {
                    op: "loop",
                    blockType: empty,
                    body: [
                      get(5),
                      ...nonnull(1),
                      { op: "sequence.length" },
                      { op: "i32.ge_u" },
                      { op: "br_if", depth: 1 },
                      ...nonnull(1),
                      get(5),
                      { op: "sequence.get", type: d.mapTypeIdx },
                      { op: "local.tee", index: 3 },
                      { op: "object.is_null" },
                      { op: "i32.eqz" },
                      {
                        op: "if",
                        blockType: empty,
                        then: [
                          ...entryField(d, 3, 2),
                          n(flags.tombstone),
                          { op: "i32.and" },
                          { op: "i32.eqz" },
                          {
                            op: "if",
                            blockType: empty,
                            then: [
                              get(2),
                              { op: "object.is_null" },
                              {
                                op: "if",
                                blockType: { kind: "val", type: { kind: "i32" } },
                                then: [n(1)],
                                else: order(2, 3),
                              },
                              {
                                op: "if",
                                blockType: empty,
                                then: [
                                  get(4),
                                  { op: "object.is_null" },
                                  {
                                    op: "if",
                                    blockType: { kind: "val", type: { kind: "i32" } },
                                    then: [n(1)],
                                    else: order(3, 4),
                                  },
                                  { op: "if", blockType: empty, then: [get(3), set(4)] },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      get(5),
                      n(1),
                      { op: "i32.add" },
                      set(5),
                      { op: "br", depth: 0 },
                    ],
                  },
                ],
              },
              get(4),
              { op: "object.is_null" },
              { op: "br_if", depth: 1 },
              get(6),
              ...entryField(d, 4, 0),
              { op: "value.from_object" },
              call(d.push),
              get(4),
              set(2),
              { op: "br", depth: 0 },
            ],
          },
        ],
      },
      get(6),
    ],
  };
}
