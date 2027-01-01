// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef, FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { buildStandardTryTable } from "../../../wasm/physical/exception-control.js";
import {
  BFN_ID_FIELD_IDX,
  CLOSURE_ARITY_FIELD_IDX,
  CLOSURE_BAG_FIELD_IDX,
  CLOSURE_FUNC_FIELD_IDX,
} from "./closure-layouts.js";
import { BUILTIN_FUNCTION_PROTOTYPE_FIELD, BUILTIN_FUNCTION_INITIAL_NAME_FIELD } from "./builtin-function-layouts.js";
import {
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  asOrdinaryObject,
  markObjectFlag,
  testBrand,
} from "./ordinary-object-descriptor-common.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { REALM_BRAND, realmMethodId } from "../../contracts/native-realm-catalog.js";
import { realmFamilyAllocation, realmFamilySeed, type RealmFamilyOperands } from "./realm-family-bodies.js";
import { TABLE_WALK_LOCALS, tableWalkFrom, type GlobalObjectOperands } from "./global-key-bodies.js";
import {
  localGet as get,
  localSet as set,
  globalGet,
  i32Const,
  i32Local,
  ifEmpty,
  asEq,
  block,
  localTee,
  objectAs,
  objectIs,
  recordGet,
  unlessSame,
  miss,
  eqz,
} from "./emit-idioms.js";

export interface BuiltinFunctionEntryOperands {
  readonly id: string;
  readonly typeIdx: number;
  /**
   * The closure metadata type this carrier extends, or an earlier entry's the engine treats as identical; `match`
   * excludes its subtypes from the source arm.
   */
  readonly metadataTypeIdx: number;
  readonly metadataId: number;
  /** When realms are copied, the callee holds its own realm's wrapper. */
  readonly homeCallType?: number;
  readonly singleton: number;
  readonly lifted: FuncHandle;
  readonly algorithm: FuncHandle;
  readonly initialName: readonly NeutralInstr[];
  readonly initialLength: number;
  readonly userFormalCount: number;
  /**
   * (#7354 P1) An `object-prototype-method` is a data property of the realm's Object.prototype; (#7354 G1) a `native`
   * family member's holder is in its family's property lists.
   */
  readonly behavior: "function-prototype" | "throw-type-error" | "object-prototype-method" | "native";
  /** (#7739) A `native` member's algorithm `(this) -> value` that its family's resource supplies (a getter). */
  readonly supplied?: FuncHandle;
  /** `object-prototype`, `function-prototype`, or (#7354 G1) an earlier entry's id. */
  readonly prototype: string;
  /** (#7979) The catalog's IsConstructor: a function that is not gets its bag's not-a-constructor bit. */
  readonly constructible: boolean;
  readonly properties: RealmFamilyOperands["entries"][number]["properties"];
  /** (#7350 B3a) The catalog models only this entry's identity: a miss among its own properties aborts. */
  readonly identityOnly?: true;
  /** (#7739) With `identityOnly` or `fixed`: the function that aborts, its name naming this entry. */
  readonly unmodelledAbort?: FuncHandle;
  /** (#7580) The entry's own properties never change: a define, an effective [[Set]] or delete aborts. */
  readonly fixed?: true;
}
export interface BuiltinFunctionBodyOperands extends Pick<
  RealmFamilyOperands,
  | "createWithPrototype"
  | "text"
  | "objects"
  | "rootProperties"
  | "brandsBuiltIns"
  | "wrapperAllocation"
  | "boxFamilySymbol"
> {
  readonly rootTypeIdx: number;
  readonly realmTypeIdx: number;
  readonly objectTypeIdx: number;
  /** (#8480) The index of the first private slot of the ordinary object's subtypes. */
  readonly firstSlot: number;
  readonly vectorTypeIdx: number;
  readonly vectorArrayTypeIdx: number;
  /** (#8718) Where the realm holds the global object. */
  readonly globalObject?: GlobalObjectOperands;
  /**
   * (#8045) Where the realm holds the global object or (#8150) a partially materialized prototype: the kernel's list
   * of its stored keys.
   */
  readonly storedOwnKeys?: FuncHandle;
  readonly realm: number;
  readonly objectPrototype: number;
  /** Private vector ordered by metadata id. Only present when ids coincide with catalog positions. */
  readonly ordinalTable?: number;
  readonly state: number;
  readonly undefinedGlobal: number;
  readonly boxedBooleanTypeIdx: TypeHandle;
  readonly initializer: FuncHandle;
  readonly match: FuncHandle;
  readonly callVector: FuncHandle;
  readonly bag: FuncHandle;
  readonly newVector: FuncHandle;
  readonly push: FuncHandle;
  readonly createNull: FuncHandle;
  readonly boxNumber: FuncHandle;
  readonly defineDataBody: FuncHandle;
  readonly defineAccessorBody: FuncHandle;
  readonly defineAttributes: FuncHandle;
  readonly typeError: FuncHandle;
  /** The runtime's own record of an error, which a realm without the Error family throws. */
  readonly errorTypeIdx: number;
  readonly exceptionTag: number;
  readonly lengthKey: readonly NeutralInstr[];
  readonly nameKey: readonly NeutralInstr[];
  readonly errors: readonly (readonly NeutralInstr[])[];
  readonly entries: readonly BuiltinFunctionEntryOperands[];
  /**
   * (#7354 O2) Where a source closure can be an accessor half: per arity (0 a getter, 1 a setter) the program's
   * dispatcher `(receiver, callee, …args)`.
   */
  readonly accessorCalls?: readonly [FuncHandle, FuncHandle];
  /** (#8602) The realm's proxy carrier, where it holds proxies: a proxy can be an accessor half. */
  readonly proxyTypeIdx?: number;
  /**
   * (#8038, #8130) Where the realm holds generator functions: the global of their [[Prototype]],
   * %GeneratorFunction.prototype% ({@link sourceClosurePrototype}).
   */
  readonly generatorFunctionPrototype?: number;
  /**
   * (#8167) Where the program defines derived classes or (#9020) changes the [[Prototype]] of a function: the type of
   * the bag that holds a derived constructor's, or the changed one ({@link sourceClosurePrototype}).
   */
  readonly derivedConstructorBag?: number;
}
export type BuiltinFunctionDefinition = { locals: LocalDef[]; body: NeutralInstr[] };
/** (#7354 P1) A writable, non-enumerable, configurable data property's descriptor word, every field present. */
const OBJECT_PROTOTYPE_METHOD_WORD =
  flags.writable |
  flags.configurable |
  flags.writableSpecified |
  flags.enumerableSpecified |
  flags.configurableSpecified |
  flags.hasValue;
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
export const BUILTIN_REALM_INITIALIZED = 2;
const OBJECT_VALUE_OF_ID = realmMethodId("Object.prototype", "valueOf");
const HAS_OWN_PROPERTY_ID = realmMethodId("Object.prototype", "hasOwnProperty");

/** Reentry and a previous initialization failure must still go through the initializer. */
export function ensureBuiltinRealm(d: Pick<BuiltinFunctionBodyOperands, "state" | "initializer">): NeutralInstr[] {
  return [
    globalGet(d.state),
    { op: "i32.const", value: BUILTIN_REALM_INITIALIZED },
    { op: "i32.ne" },
    { op: "if", blockType: { kind: "empty" }, then: [call(d.initializer)] },
  ];
}
/** A held object may only be read directly after bootstrap has finished. Reload the live global on every read. */
export function readBuiltinRealmGlobal(
  d: Pick<BuiltinFunctionBodyOperands, "state" | "initializer">,
  index: number,
): NeutralInstr[] {
  return [...ensureBuiltinRealm(d), globalGet(index)];
}
export function builtinUndefined(d: Pick<BuiltinFunctionBodyOperands, "undefinedGlobal">): NeutralInstr[] {
  return [globalGet(d.undefinedGlobal), { op: "value.from_object" }];
}
/** ToObject of parameter 0 where it is an ordinary object; any other value is the run-time abort. */
function ordinaryObjectItself(d: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">): NeutralInstr[] {
  return [
    get(0),
    { op: "value.to_object" },
    { op: "object.is", type: d.objectTypeIdx },
    { op: "if", blockType: { kind: "empty" }, then: [get(0), { op: "return" }] },
    { op: "unreachable" },
  ];
}
/** Throw the error `create` builds from `message` (an externref string) on the kernel's exception tag. */
export function builtinThrow(
  d: Pick<BuiltinFunctionBodyOperands, "exceptionTag">,
  create: FuncHandle,
  message: readonly NeutralInstr[],
): NeutralInstr[] {
  return [...structuredClone(message), call(create), { op: "throw", tagIdx: d.exceptionTag }];
}
/** {@link builtinThrow} of a TypeError. */
export function builtinTypeError(
  d: Pick<BuiltinFunctionBodyOperands, "typeError" | "exceptionTag">,
  message: readonly NeutralInstr[],
): NeutralInstr[] {
  return builtinThrow(d, d.typeError, message);
}
export function builtinFailure(d: BuiltinFunctionBodyOperands, ordinal = 0): NeutralInstr[] {
  return builtinTypeError(d, d.errors[ordinal]!);
}
export function builtinRoot(d: BuiltinFunctionBodyOperands, local = 0): NeutralInstr[] {
  return [get(local), { op: "value.to_object" }, { op: "object.as", type: d.rootTypeIdx }];
}
/** The bag of the source closure an externref on the stack holds, as an anyref. */
const closureBag = (d: Pick<BuiltinFunctionBodyOperands, "rootTypeIdx">): NeutralInstr[] => [
  { op: "value.to_object" },
  { op: "object.as", type: d.rootTypeIdx },
  { op: "record.get", type: d.rootTypeIdx, field: CLOSURE_BAG_FIELD_IDX },
  { op: "value.to_object" },
];
/** (#8038) Whether the source closure `closure` leaves is a generator function: its bag carries the brand. */
export function isGeneratorFunction(
  d: Pick<BuiltinFunctionBodyOperands, "rootTypeIdx" | "objectTypeIdx">,
  closure: readonly NeutralInstr[],
): NeutralInstr[] {
  const bagFlags = [...closure, ...closureBag(d), { op: "object.as", type: d.objectTypeIdx } as const, flagsOf(d)];
  return testBrand(bagFlags, REALM_BRAND.generatorFunction);
}
/**
 * (#7354 C) The [[Prototype]] of the source closure `closure` leaves: the realm's Function.prototype, or (#8130)
 * %GeneratorFunction.prototype% for a generator function, or the one its bag holds: (#8167) the heritage of a derived
 * class's constructor, (#9020) what `Object.setPrototypeOf` gave a function.
 */
export function sourceClosurePrototype(
  d: Pick<
    BuiltinFunctionBodyOperands,
    "rootTypeIdx" | "objectTypeIdx" | "entries" | "generatorFunctionPrototype" | "derivedConstructorBag" | "firstSlot"
  >,
  closure: readonly NeutralInstr[],
): NeutralInstr[] {
  const functionPrototype: NeutralInstr[] = [
    globalGet(d.entries[0]!.singleton),
    { op: "object.non_null" },
    { op: "value.from_object" },
  ];
  const implicit: NeutralInstr[] =
    d.generatorFunctionPrototype === undefined
      ? functionPrototype
      : [
          ...isGeneratorFunction(d, closure),
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "externref" } },
            then: [globalGet(d.generatorFunctionPrototype)],
            else: functionPrototype,
          },
        ];
  if (d.derivedConstructorBag === undefined) return implicit;
  const bag = [...closure, ...closureBag(d)];
  return [
    ...bag,
    { op: "object.is", type: d.derivedConstructorBag },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [...derivedConstructorPrototype(d.derivedConstructorBag, d.firstSlot, bag)],
      else: implicit,
    },
  ];
}
/** (#8167) The [[Prototype]] a derived constructor's bag (`bag`, an anyref) holds in its field `slot`, its heritage. */
export const derivedConstructorPrototype = (
  bagType: number,
  slot: number,
  bag: readonly NeutralInstr[],
): NeutralInstr[] => [...bag, { op: "object.as", type: bagType }, { op: "record.get", type: bagType, field: slot }];
/** (#7354 C) `match`'s answer for a source closure: one ordinal after the builtin entries. */
export function sourceClosureOrdinal(d: { readonly entries: readonly unknown[] }): number {
  return d.entries.length + 1;
}
/** Whether the matcher's authenticated ordinal for a carrier identifies a source closure layout. */
export function hasSourceClosureLayout(d: Pick<BuiltinFunctionBodyOperands, "match" | "entries">): NeutralInstr[] {
  return [{ op: "call", funcIdx: d.match }, { op: "i32.const", value: sourceClosureOrdinal(d) }, { op: "i32.eq" }];
}
/** (#8827) Whether the object in `local` is a bound function: a source closure without a funcref. */
export const isBoundFunction = (d: BuiltinFunctionBodyOperands, local: number): NeutralInstr[] => [
  get(local),
  ...hasSourceClosureLayout(d),
  {
    op: "if",
    blockType: { kind: "val", type: { kind: "i32" } },
    then: [
      ...builtinRoot(d, local),
      { op: "record.get", type: d.rootTypeIdx, field: CLOSURE_FUNC_FIELD_IDX },
      { op: "object.is_null" },
    ],
    else: [{ op: "i32.const", value: 0 }],
  },
];
/** Test one representative of each distinct builtin layout after the closure-root proof. */
function testBuiltinMetadata(
  d: Pick<BuiltinFunctionBodyOperands, "entries">,
  candidate: number,
  hit: (type: number) => NeutralInstr,
): NeutralInstr[] {
  const layouts = new Set(d.entries.map((entry) => entry.metadataTypeIdx));
  return [...layouts].flatMap((type) => [get(candidate), objectIs(type), hit(type)]);
}
/** After a closure-root proof, leave the current block where `then`, which runs for a builtin carrier, answers 1. */
export function branchOnBuiltinWhere(
  d: Pick<BuiltinFunctionBodyOperands, "entries">,
  candidate: number,
  then: readonly NeutralInstr[],
): NeutralInstr[] {
  return testBuiltinMetadata(d, candidate, () => ifEmpty([...structuredClone(then), { op: "br_if", depth: 1 }]));
}
/** Whether the builtin carrier in `candidate` is not an entry's own singleton. */
export const isForgedBuiltin = (d: Pick<BuiltinFunctionBodyOperands, "match">, candidate: number): NeutralInstr[] => [
  get(candidate),
  { op: "value.from_object" },
  call(d.match),
  { op: "i32.eqz" },
];
/** After a closure-root proof, leave the current block for a builtin carrier that is not an entry's own singleton. */
export const branchOnForgedBuiltin = (
  d: Pick<BuiltinFunctionBodyOperands, "entries" | "match">,
  candidate: number,
): NeutralInstr[] => branchOnBuiltinWhere(d, candidate, isForgedBuiltin(d, candidate));
export const BUILTIN_BUCKETS = 64;

/** Only the exact singleton authenticates a builtin. Its immutable metadata id locates the
 * candidate but cannot by itself rule out a clone or a function from another realm. */
function dispatchBuiltinOrdinal(d: BuiltinFunctionBodyOperands): NeutralInstr[] {
  const select = testBuiltinMetadata(d, 1, (type) =>
    ifEmpty([get(1), objectAs(type), recordGet(type, BFN_ID_FIELD_IDX), { op: "br", depth: 1 }]),
  );
  // Without builtin metadata the closure is a source function.
  select.push(i32Const(sourceClosureOrdinal(d)), { op: "return" });
  const id: NeutralInstr = { op: "block", blockType: { kind: "val", type: { kind: "i32" } }, body: select };
  if (d.ordinalTable === undefined) return searchBuiltinBucket(d, id);
  // Frequent receivers of borrowed calls are the realm's own property test and Function.prototype.
  const direct = d.entries.flatMap((entry, i) =>
    entry.behavior === "function-prototype" || entry.id === HAS_OWN_PROPERTY_ID ? singletonHit(entry, i) : [],
  );
  const table = globalGet(d.ordinalTable);
  return [
    ...direct,
    block([
      id,
      localTee(3),
      i32Const(d.entries.length),
      { op: "i32.ge_u" },
      miss,
      // A reentrant lookup during allocation has no published singleton yet.
      table,
      { op: "object.is_null" },
      miss,
      ...asEq(globalGet(d.ordinalTable), get(3), { op: "sequence.get", type: d.vectorArrayTypeIdx }),
      get(2),
      ...unlessSame,
      get(3),
      i32Const(1),
      { op: "i32.add" },
      { op: "return" },
    ]),
  ];
}

const singletonHit = (entry: BuiltinFunctionEntryOperands, index: number): NeutralInstr[] => [
  get(2),
  globalGet(entry.singleton),
  { op: "object.same" },
  ifEmpty([i32Const(index + 1), { op: "return" }]),
];

/** Sparse or shared ids select a bounded bucket of candidates. */
function searchBuiltinBucket(d: BuiltinFunctionBodyOperands, id: NeutralInstr): NeutralInstr[] {
  const size = Math.min(BUILTIN_BUCKETS, 2 ** Math.ceil(Math.log2(Math.max(1, d.entries.length))));
  const buckets = Array.from({ length: size }, (): NeutralInstr[] => []);
  const targets = buckets.map((_, i) => i);
  let code: NeutralInstr[] = [
    id,
    i32Const(size - 1),
    { op: "i32.and" },
    { op: "br_table", targets, defaultDepth: size },
  ];
  for (const [index, entry] of d.entries.entries()) {
    buckets[entry.metadataId & (size - 1)]!.push(...singletonHit(entry, index));
  }
  for (const bucket of buckets) code = [block(code), ...bucket, ...returnZero()];
  return [block(code)];
}
const candidateLocal = (): LocalDef => ({ name: "candidate", type: { kind: "anyref" } });
const returnZero = (): NeutralInstr[] => [i32Const(0), { op: "return" }];

/** The common input of the ordinal and source-layout tests, saved in the first local after parameter zero. */
function requireClosure(d: BuiltinFunctionBodyOperands, miss: NeutralInstr[]): NeutralInstr[] {
  return [
    ...ensureBuiltinRealm(d),
    get(0),
    { op: "value.to_object" },
    localTee(1),
    objectIs(d.rootTypeIdx),
    eqz,
    ifEmpty(miss),
  ];
}

/** All metadata layouts fail the source test, regardless of which realm owns the singleton. */
export function buildSourceClosureLayoutDefinition(d: BuiltinFunctionBodyOperands): BuiltinFunctionDefinition {
  return {
    locals: [candidateLocal()],
    body: [
      ...requireClosure(d, returnZero()),
      ...testBuiltinMetadata(d, 1, () => ifEmpty(returnZero())),
      { op: "i32.const", value: 1 },
    ],
  };
}

/**
 * The function-object ordinal of a value: a builtin entry's (1..n) when it is that entry's own singleton of this
 * realm, {@link sourceClosureOrdinal} for a source closure, 0 otherwise. A source closure is the closure root without
 * builtin metadata: every builtin carrier, a clone or forgery included, is a metadata subtype, and no source capture
 * layout can coincide with it (`requireSourceMetadataSeparation`), so the exclusion keeps forgeries out of both arms.
 */
export function buildBuiltinFunctionMatchDefinition(d: BuiltinFunctionBodyOperands): BuiltinFunctionDefinition {
  return {
    locals: [
      candidateLocal(),
      { name: "closure", type: { kind: "ref_null", typeIdx: d.rootTypeIdx } },
      ...(d.ordinalTable === undefined ? [] : [i32Local("ordinal")]),
    ],
    body: [
      ...requireClosure(d, returnZero()),
      get(1),
      { op: "object.as", type: d.rootTypeIdx },
      set(2),
      ...dispatchBuiltinOrdinal(d),
      { op: "i32.const", value: 0 },
    ],
  };
}
/** The realm `$Object`'s flags field (`ordinaryParent` reads its null-prototype bit 0x80 there). */
const OBJECT_FLAGS_FIELD = 4;
/**
 * (#7354 O2) A bit of a function's bag's flags, free on the realm `$Object`: the function has no [[Construct]]. The
 * legacy codegen's positive `OBJ_FLAG_CONSTRUCTOR` (0x20, `builtin-callable-brand.ts`) brands its own objects, not this
 * realm's.
 */
export const NOT_CONSTRUCTOR = 0x40;
/** The bag the externref `bag` leaves, as the realm's `$Object`. */
function bagObject(
  kernel: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">,
  bag: readonly NeutralInstr[],
): NeutralInstr[] {
  return [...bag, { op: "value.to_object" }, { op: "object.as", type: kernel.objectTypeIdx }];
}
const flagsOf = (kernel: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">): NeutralInstr => ({
  op: "record.get",
  type: kernel.objectTypeIdx,
  field: OBJECT_FLAGS_FIELD,
});

/**
 * Sets the {@link NOT_CONSTRUCTOR} bit of the bag that `bag` leaves (an externref; read twice, so a local's or a
 * global's field): a source function without [[Construct]], and (#7979) a built-in function the catalog does not mark
 * constructible.
 */
export function markNotConstructor(
  kernel: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">,
  bag: readonly NeutralInstr[],
): NeutralInstr[] {
  return markObjectFlag(kernel.objectTypeIdx, bag, NOT_CONSTRUCTOR);
}

/** (#7354 O2) IsConstructor of the function whose bag `bag` leaves: its not-a-constructor bit is clear. */
export function isConstructorBit(
  kernel: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">,
  bag: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    ...bagObject(kernel, bag),
    flagsOf(kernel),
    { op: "i32.const", value: NOT_CONSTRUCTOR },
    { op: "i32.and" },
    { op: "i32.eqz" },
  ];
}

/**
 * OrdinaryFunctionCreate's `length`, then SetFunctionName's `name`: non-writable, non-enumerable, configurable data
 * properties (descriptor word 0xbc). Builtin and (#7354 C) source functions share it; each supplies the object it
 * defines on, the define function (both answer an externref, dropped) and the f64 length and externref name.
 */
export function buildFunctionLengthNameSeed(
  d: Pick<BuiltinFunctionBodyOperands, "lengthKey" | "nameKey" | "boxNumber">,
  target: () => NeutralInstr[],
  define: FuncHandle,
  length: readonly NeutralInstr[],
  name: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    ...target(),
    ...structuredClone(d.lengthKey),
    ...structuredClone(length),
    call(d.boxNumber),
    { op: "f64.const", value: 0xbc },
    call(define),
    { op: "drop" },
    ...target(),
    ...structuredClone(d.nameKey),
    ...structuredClone(name),
    { op: "f64.const", value: 0xbc },
    call(define),
    { op: "drop" },
  ];
}
/**
 * An entry's [[Prototype]]: Object.prototype for %Function.prototype%, %Function.prototype% for every other one but
 * (#7354 G1) a family member linked to an earlier entry (a NativeError constructor to %Error%).
 */
function entryPrototype(d: BuiltinFunctionBodyOperands, entry: BuiltinFunctionEntryOperands): NeutralInstr[] {
  if (entry.behavior === "function-prototype") return [globalGet(d.objectPrototype)];
  const linked =
    entry.prototype === "function-prototype" ? d.entries[0] : d.entries.find(({ id }) => id === entry.prototype);
  return [globalGet(linked!.singleton), { op: "value.from_object" }];
}
/** Publish the private index after allocating every singleton, before seeding properties. */
function singletonTable(d: BuiltinFunctionBodyOperands): NeutralInstr[] {
  if (d.ordinalTable === undefined) return [];
  return [
    ...d.entries.flatMap((entry): NeutralInstr[] => [globalGet(entry.singleton), { op: "value.from_object" }]),
    { op: "sequence.new_fixed", type: d.vectorArrayTypeIdx, length: d.entries.length },
    { op: "global.set", index: d.ordinalTable },
  ];
}

export function buildBuiltinFunctionInitializer(d: BuiltinFunctionBodyOperands): BuiltinFunctionDefinition {
  const allocate: NeutralInstr[] = [
    { op: "record.new", type: d.realmTypeIdx },
    { op: "global.set", index: d.realm },
    call(d.createNull),
    { op: "global.set", index: d.objectPrototype },
    ...d.entries.flatMap((entry): NeutralInstr[] => [
      { op: "function.value", function: entry.lifted },
      { op: "i32.const", value: entry.userFormalCount },
      call(d.createNull),
      { op: "i32.const", value: 0 },
      { op: "i32.const", value: entry.metadataId },
      ...entryPrototype(d, entry),
      globalGet(d.realm),
      { op: "object.non_null" },
      ...structuredClone(entry.initialName),
      { op: "record.new", type: entry.typeIdx },
      { op: "global.set", index: entry.singleton },
    ]),
    ...singletonTable(d),
    // (#7354 G1) The held families' prototype objects, once every entry they hold exists.
    ...realmFamilyAllocation(d),
  ];
  const seed: NeutralInstr[] = d.entries.flatMap((entry) => {
    const bag = (): NeutralInstr[] => [
      globalGet(entry.singleton),
      { op: "object.non_null" },
      { op: "record.get", type: entry.typeIdx, field: CLOSURE_BAG_FIELD_IDX },
    ];
    const body = buildFunctionLengthNameSeed(
      d,
      bag,
      d.defineDataBody,
      [{ op: "f64.const", value: entry.initialLength }],
      [...entry.initialName, { op: "value.from_object" }],
    );
    if (!entry.constructible) body.push(...markNotConstructor(d, bag()));
    // (#7354 P1) A method is Object.prototype's writable, non-enumerable, configurable data property, keyed by its name.
    if (entry.behavior === "object-prototype-method")
      body.push(
        globalGet(d.objectPrototype),
        ...structuredClone(entry.initialName),
        { op: "value.from_object" },
        globalGet(entry.singleton),
        { op: "value.from_object" },
        { op: "f64.const", value: OBJECT_PROTOTYPE_METHOD_WORD },
        call(d.defineDataBody),
        { op: "drop" },
      );
    if (entry.behavior === "throw-type-error")
      body.push(
        ...bag(),
        ...structuredClone(d.lengthKey),
        { op: "f64.const", value: 32 },
        call(d.defineAttributes),
        ...bag(),
        ...structuredClone(d.nameKey),
        { op: "f64.const", value: 32 },
        call(d.defineAttributes),
        ...bag(),
        ...asOrdinaryObject(d.objectTypeIdx),
        { op: "i32.const", value: flags.nonExtensible | flags.nullPrototype },
        { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
      );
    return body;
  });
  return {
    locals: d.globalObject ? [...TABLE_WALK_LOCALS] : [],
    body: [
      globalGet(d.state),
      { op: "i32.const", value: -1 },
      { op: "i32.eq" },
      { op: "if", blockType: { kind: "empty" }, then: builtinFailure(d, 3) },
      globalGet(d.state),
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }] },
      { op: "i32.const", value: 1 },
      { op: "global.set", index: d.state },
      // A standard try_table, as every guard on this regime: V8 refuses a module that mixes it with a legacy try.
      buildStandardTryTable(
        { kind: "empty" },
        [
          ...allocate,
          ...seed,
          ...realmFamilySeed(d, tableWalkFrom(0)),
          { op: "i32.const", value: BUILTIN_REALM_INITIALIZED },
          { op: "global.set", index: d.state },
        ],
        [
          {
            kind: "catch",
            tagIdx: d.exceptionTag,
            payloadType: { kind: "externref" },
            body: [
              { op: "i32.const", value: -1 },
              { op: "global.set", index: d.state },
              { op: "throw", tagIdx: d.exceptionTag },
            ],
          },
        ],
      ),
    ],
  };
}
export function buildBuiltinFunctionSingletonDefinition(
  d: BuiltinFunctionBodyOperands,
  entry: BuiltinFunctionEntryOperands,
): BuiltinFunctionDefinition {
  return {
    locals: [],
    body: [
      ...ensureBuiltinRealm(d),
      globalGet(entry.singleton),
      { op: "object.non_null" },
      { op: "value.from_object" },
    ],
  };
}
/** No source argc/this/extras or active-realm global is touched by this transport. */
export function buildBuiltinFunctionLiftedDefinition(
  d: BuiltinFunctionBodyOperands,
  entry: BuiltinFunctionEntryOperands,
  ordinal: number,
): BuiltinFunctionDefinition {
  return {
    locals: [],
    body: [
      get(0),
      { op: "value.from_object" },
      call(d.match),
      { op: "i32.const", value: ordinal + 1 },
      { op: "i32.ne" },
      { op: "if", blockType: { kind: "empty" }, then: builtinFailure(d) },
      get(1),
      get(2),
      call(entry.algorithm),
    ],
  };
}
/**
 * %Function.prototype% answers `undefined`, %ThrowTypeError% throws its TypeError; (#7354 P1) an Object.prototype
 * method called through a value is the run-time abort: its algorithm needs the program's ToPropertyKey, so the
 * Prepared path writes it where a call reads the method (`dynamic-prototype-methods.ts`); (#7354 G1) so is a family
 * member (an Error constructor's ToString(message) is the program's, `dynamic-error-constructors.ts`), unless
 * (#7739) its family supplies the algorithm, which takes the receiver alone. (#8758) %Object.prototype.valueOf% answers
 * an ordinary object with itself: the realm's own ToPrimitive (an array's length) calls it on one.
 */
export function buildBuiltinFunctionAlgorithmDefinition(
  d: BuiltinFunctionBodyOperands,
  { id, behavior, supplied }: Pick<BuiltinFunctionEntryOperands, "id" | "behavior" | "supplied">,
): BuiltinFunctionDefinition {
  const body: NeutralInstr[] =
    supplied !== undefined
      ? [get(0), call(supplied)]
      : behavior === "function-prototype"
        ? builtinUndefined(d)
        : behavior === "throw-type-error"
          ? builtinFailure(d, 2)
          : id === OBJECT_VALUE_OF_ID
            ? ordinaryObjectItself(d)
            : [{ op: "unreachable" }];
  return { locals: [], body };
}
/** An ordinal selects an algorithm, but only the function object selects its home realm (#8781). */
export function buildBuiltinFunctionCallDefinition(d: BuiltinFunctionBodyOperands): BuiltinFunctionDefinition {
  return {
    locals: [i32Local("ordinal")],
    body: [
      get(0),
      call(d.match),
      { op: "local.set", index: 3 },
      ...d.entries.flatMap((entry, ordinal): NeutralInstr[] => [
        get(3),
        { op: "i32.const", value: ordinal + 1 },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then:
            entry.homeCallType === undefined
              ? [get(1), get(2), call(entry.algorithm), { op: "return" }]
              : [
                  ...builtinRoot(d),
                  get(1),
                  get(2),
                  ...builtinRoot(d),
                  { op: "record.get", type: d.rootTypeIdx, field: CLOSURE_FUNC_FIELD_IDX },
                  { op: "object.as", type: entry.homeCallType },
                  { op: "function.call", type: entry.homeCallType },
                  { op: "return" },
                ],
        },
      ]),
      ...builtinFailure(d),
    ],
  };
}
/** Checked named-argument load preserves omission separately in the vector's actual length. */
export function buildBuiltinFunctionArgument(
  d: Pick<BuiltinFunctionBodyOperands, "vectorTypeIdx" | "vectorArrayTypeIdx" | "undefinedGlobal">,
  vectorLocal: number,
  argument: number,
): NeutralInstr[] {
  if (!Number.isSafeInteger(argument) || argument < 0) throw new Error("builtin argument: invalid index");
  return [
    get(vectorLocal),
    { op: "record.get", type: d.vectorTypeIdx, field: 0 },
    { op: "i32.const", value: argument },
    { op: "i32.gt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [
        get(vectorLocal),
        { op: "record.get", type: d.vectorTypeIdx, field: 1 },
        { op: "i32.const", value: argument },
        { op: "sequence.get", type: d.vectorArrayTypeIdx },
      ],
      else: builtinUndefined(d),
    },
  ];
}
/** A call's arguments, each an instruction sequence, and the free externref local their vector is built in. */
export interface BuiltinCallArguments {
  readonly vector: number;
  readonly values: readonly (readonly NeutralInstr[])[];
}
/**
 * Call(callee, receiver, args) of a built-in through the kernel's `callVector`, leaving the result. Without `args` the
 * new vector is passed as made.
 */
export function buildBuiltinVectorCall(
  d: Pick<BuiltinFunctionBodyOperands, "newVector" | "push" | "vectorTypeIdx" | "callVector">,
  callee: readonly NeutralInstr[],
  receiver: readonly NeutralInstr[],
  args?: BuiltinCallArguments,
): NeutralInstr[] {
  const tail: NeutralInstr[] = [
    { op: "value.to_object" },
    { op: "object.as", type: d.vectorTypeIdx },
    call(d.callVector),
  ];
  if (!args) return [...callee, ...receiver, call(d.newVector), ...tail];
  const { vector, values } = args;
  return [
    call(d.newVector),
    { op: "local.set", index: vector },
    ...values.flatMap((value): NeutralInstr[] => [get(vector), ...value, call(d.push)]),
    ...callee,
    ...receiver,
    get(vector),
    ...tail,
  ];
}
export function buildBuiltinFunctionMethodDefinition(
  d: BuiltinFunctionBodyOperands,
  arity: number,
): BuiltinFunctionDefinition {
  return {
    locals: [{ name: "arguments", type: { kind: "externref" } }],
    body: buildBuiltinVectorCall(d, [get(0)], [get(1)], {
      vector: arity + 2,
      values: Array.from({ length: arity }, (_, index) => [get(index + 2)]),
    }),
  };
}
export function buildBuiltinFunctionSlotDefinition(
  d: BuiltinFunctionBodyOperands,
  slot: "bag" | "prototype" | "initialName" | "arity",
): BuiltinFunctionDefinition {
  if (slot === "prototype" || slot === "initialName") return builtinMetadataSlot(d, slot);
  // (#7354 O1) An ordinary object is its own bag, so every own-property role over `bag` is total over the objects a
  // source program holds: its ordinary objects and its function objects.
  const ordinaryBag: NeutralInstr[] =
    slot === "bag"
      ? [
          get(0),
          { op: "value.to_object" },
          { op: "object.is", type: d.objectTypeIdx },
          // Match used to ensure the realm even for an ordinary owner. A poisoned realm still throws.
          { op: "if", blockType: { kind: "empty" }, then: [...ensureBuiltinRealm(d), get(0), { op: "return" }] },
        ]
      : [];
  // The root test proves a source closure unless the value carries builtin metadata.
  // A metadata carrier still needs the realm's exact singleton check.
  return {
    locals: [candidateLocal()],
    body: [
      ...ordinaryBag,
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...requireClosure(d, [{ op: "br", depth: 1 }]),
          ...branchOnForgedBuiltin(d, 1),
          get(1),
          { op: "object.as", type: d.rootTypeIdx },
          {
            op: "record.get",
            type: d.rootTypeIdx,
            field: slot === "bag" ? CLOSURE_BAG_FIELD_IDX : CLOSURE_ARITY_FIELD_IDX,
          },
          { op: "return" },
        ],
      },
      ...builtinFailure(d),
    ],
  };
}

/** The ids of the accessors `RegExp["$&"]`, `$+`, `` $` `` and `$'`, whose names a NativeFunction text cannot spell. */
const PUNCTUATED_ACCESSOR = /\$[&+`']%$/;

/**
 * `js.object.built-in-name(value)`: the `initialName` of a built-in function, null for any other value and for a
 * {@link PUNCTUATED_ACCESSOR}.
 */
export function buildBuiltInNameDefinition(
  d: Pick<BuiltinFunctionBodyOperands, "match" | "entries">,
  initialName: FuncHandle,
): BuiltinFunctionDefinition {
  const ordinal = 1;
  const without = d.entries.flatMap(({ id }, index) => (PUNCTUATED_ACCESSOR.test(id) ? [index + 1] : []));
  return {
    locals: [i32Local("ordinal")],
    body: [
      get(0),
      call(d.match),
      { op: "local.tee", index: ordinal },
      // A built-in's ordinal is from 1 to the last before a source closure's; 0 is no function.
      { op: "i32.const", value: 1 },
      { op: "i32.sub" },
      { op: "i32.const", value: sourceClosureOrdinal(d) - 1 },
      { op: "i32.lt_u" },
      ...without.flatMap((v): NeutralInstr[] => [get(ordinal), i32Const(v), { op: "i32.ne" }, { op: "i32.and" }]),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [get(0), call(initialName)],
        else: [{ op: "value.null" }],
      },
    ],
  };
}

/** match authenticates the receiver and returns its entry ordinal, then one branch selects its layout. */
function builtinMetadataSlot(
  d: BuiltinFunctionBodyOperands,
  slot: "prototype" | "initialName",
): BuiltinFunctionDefinition {
  // Branch depths count outwards from entry zero, followed by the source and failure blocks.
  const source = d.entries.length;
  const invalid = source + 1;
  let dispatch: NeutralInstr[] = [
    get(0),
    call(d.match),
    { op: "br_table", targets: [invalid, ...d.entries.map((_, index) => index), source], defaultDepth: invalid },
  ];
  for (const entry of d.entries) {
    dispatch = [
      block(dispatch),
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: entry.typeIdx },
      {
        op: "record.get",
        type: entry.typeIdx,
        field: slot === "prototype" ? BUILTIN_FUNCTION_PROTOTYPE_FIELD : BUILTIN_FUNCTION_INITIAL_NAME_FIELD,
      },
      ...(slot === "initialName" ? [{ op: "value.from_object" } as NeutralInstr] : []),
      { op: "return" },
    ];
  }
  const sourceValue: NeutralInstr[] =
    slot === "prototype" ? sourceClosurePrototype(d, [get(0)]) : [{ op: "unreachable" }];
  return {
    locals: [],
    body: [block([block(dispatch), ...sourceValue, { op: "return" }]), ...builtinFailure(d)],
  };
}
