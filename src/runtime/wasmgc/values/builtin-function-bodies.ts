// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef, FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import { buildStandardTryTable } from "../../../wasm/physical/exception-control.js";
import {
  BFN_ID_FIELD_IDX,
  CLOSURE_ARITY_FIELD_IDX,
  CLOSURE_BAG_FIELD_IDX,
  CLOSURE_FUNC_FIELD_IDX,
} from "./closure-layouts.js";
import {
  BUILTIN_FUNCTION_REALM_FIELD,
  BUILTIN_FUNCTION_PROTOTYPE_FIELD,
  BUILTIN_FUNCTION_INITIAL_NAME_FIELD,
} from "./builtin-function-layouts.js";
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

export interface BuiltinFunctionEntryOperands {
  readonly id: string;
  readonly typeIdx: number;
  /**
   * The closure metadata type this carrier extends, or an earlier entry's the engine treats as identical; `match`
   * excludes its subtypes from the source arm.
   */
  readonly metadataTypeIdx: number;
  readonly metadataId: number;
  readonly liftedTypeIdx: number;
  readonly singleton: number;
  readonly lifted: FuncHandle;
  readonly algorithm: FuncHandle;
  readonly initialName: readonly Instr[];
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
  "createWithPrototype" | "text" | "objects" | "rootProperties" | "wrapperAllocation" | "boxFamilySymbol"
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
  readonly realm: number;
  readonly objectPrototype: number;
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
  readonly exceptionTag: number;
  readonly lengthKey: readonly Instr[];
  readonly nameKey: readonly Instr[];
  readonly errors: readonly (readonly Instr[])[];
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
   * (#8167) Where the program defines derived classes: the type of a derived constructor's bag, which holds its
   * [[Prototype]] ({@link sourceClosurePrototype}).
   */
  readonly derivedConstructorBag?: number;
}
export type BuiltinFunctionDefinition = { locals: LocalDef[]; body: Instr[] };
/** (#7354 P1) A writable, non-enumerable, configurable data property's descriptor word, every field present. */
const OBJECT_PROTOTYPE_METHOD_WORD =
  flags.writable |
  flags.configurable |
  flags.writableSpecified |
  flags.enumerableSpecified |
  flags.configurableSpecified |
  flags.hasValue;
const get = (index: number): Instr => ({ op: "local.get", index });
const global = (index: number): Instr => ({ op: "global.get", index });
const call = (funcIdx: FuncHandle): Instr => ({ op: "call", funcIdx });
export const BUILTIN_REALM_INITIALIZED = 2;
const OBJECT_VALUE_OF_ID = realmMethodId("Object.prototype", "valueOf");

/** Reentry and a previous initialization failure must still go through the initializer. */
export function ensureBuiltinRealm(d: Pick<BuiltinFunctionBodyOperands, "state" | "initializer">): Instr[] {
  return [
    global(d.state),
    { op: "i32.const", value: BUILTIN_REALM_INITIALIZED },
    { op: "i32.ne" },
    { op: "if", blockType: { kind: "empty" }, then: [call(d.initializer)] },
  ];
}
/** A held object may only be read directly after bootstrap has finished. Reload the live global on every read. */
export function readBuiltinRealmGlobal(
  d: Pick<BuiltinFunctionBodyOperands, "state" | "initializer">,
  index: number,
): Instr[] {
  return [...ensureBuiltinRealm(d), global(index)];
}
export function builtinUndefined(d: Pick<BuiltinFunctionBodyOperands, "undefinedGlobal">): Instr[] {
  return [global(d.undefinedGlobal), { op: "extern.convert_any" }];
}
/** ToObject of parameter 0 where it is an ordinary object; any other value is the run-time abort. */
function ordinaryObjectItself(d: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">): Instr[] {
  return [
    get(0),
    { op: "any.convert_extern" },
    { op: "ref.test", typeIdx: d.objectTypeIdx },
    { op: "if", blockType: { kind: "empty" }, then: [get(0), { op: "return" }] },
    { op: "unreachable" },
  ];
}
/** Throw the error `create` builds from `message` (an externref string) on the kernel's exception tag. */
export function builtinThrow(
  d: Pick<BuiltinFunctionBodyOperands, "exceptionTag">,
  create: FuncHandle,
  message: readonly Instr[],
): Instr[] {
  return [...structuredClone(message), call(create), { op: "throw", tagIdx: d.exceptionTag }];
}
/** {@link builtinThrow} of a TypeError. */
export function builtinTypeError(
  d: Pick<BuiltinFunctionBodyOperands, "typeError" | "exceptionTag">,
  message: readonly Instr[],
): Instr[] {
  return builtinThrow(d, d.typeError, message);
}
export function builtinFailure(d: BuiltinFunctionBodyOperands, ordinal = 0): Instr[] {
  return builtinTypeError(d, d.errors[ordinal]!);
}
export function builtinRoot(d: BuiltinFunctionBodyOperands, local = 0): Instr[] {
  return [get(local), { op: "any.convert_extern" }, { op: "ref.cast", typeIdx: d.rootTypeIdx }];
}
/** The bag of the source closure an externref on the stack holds, as an anyref. */
const closureBag = (d: Pick<BuiltinFunctionBodyOperands, "rootTypeIdx">): Instr[] => [
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.rootTypeIdx },
  { op: "struct.get", typeIdx: d.rootTypeIdx, fieldIdx: CLOSURE_BAG_FIELD_IDX },
  { op: "any.convert_extern" },
];
/** (#8038) Whether the source closure `closure` leaves is a generator function: its bag carries the brand. */
export function isGeneratorFunction(
  d: Pick<BuiltinFunctionBodyOperands, "rootTypeIdx" | "objectTypeIdx">,
  closure: readonly Instr[],
): Instr[] {
  const bagFlags = [...closure, ...closureBag(d), { op: "ref.cast", typeIdx: d.objectTypeIdx } as const, flagsOf(d)];
  return testBrand(bagFlags, REALM_BRAND.generatorFunction);
}
/**
 * (#7354 C) The [[Prototype]] of the source closure `closure` leaves, fixed at its creation: the realm's
 * Function.prototype, or (#8130) %GeneratorFunction.prototype% for a generator function, or (#8167) for a derived
 * class's constructor, its heritage, which its bag holds.
 */
export function sourceClosurePrototype(
  d: Pick<
    BuiltinFunctionBodyOperands,
    "rootTypeIdx" | "objectTypeIdx" | "entries" | "generatorFunctionPrototype" | "derivedConstructorBag" | "firstSlot"
  >,
  closure: readonly Instr[],
): Instr[] {
  const functionPrototype: Instr[] = [
    global(d.entries[0]!.singleton),
    { op: "ref.as_non_null" },
    { op: "extern.convert_any" },
  ];
  const implicit: Instr[] =
    d.generatorFunctionPrototype === undefined
      ? functionPrototype
      : [
          ...isGeneratorFunction(d, closure),
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "externref" } },
            then: [global(d.generatorFunctionPrototype)],
            else: functionPrototype,
          },
        ];
  if (d.derivedConstructorBag === undefined) return implicit;
  const bag = [...closure, ...closureBag(d)];
  return [
    ...bag,
    { op: "ref.test", typeIdx: d.derivedConstructorBag },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [...derivedConstructorPrototype(d.derivedConstructorBag, d.firstSlot, bag)],
      else: implicit,
    },
  ];
}
/** (#8167) The [[Prototype]] a derived constructor's bag (`bag`, an anyref) holds in its field `slot`, its heritage. */
export const derivedConstructorPrototype = (bagType: number, slot: number, bag: readonly Instr[]): Instr[] => [
  ...bag,
  { op: "ref.cast", typeIdx: bagType },
  { op: "struct.get", typeIdx: bagType, fieldIdx: slot },
];
/** (#7354 C) `match`'s answer for a source closure: one ordinal after the builtin entries. */
export function sourceClosureOrdinal(d: { readonly entries: readonly unknown[] }): number {
  return d.entries.length + 1;
}
/** Whether the matcher's authenticated ordinal for a carrier identifies a source closure layout. */
export function hasSourceClosureLayout(d: Pick<BuiltinFunctionBodyOperands, "match" | "entries">): Instr[] {
  return [{ op: "call", funcIdx: d.match }, { op: "i32.const", value: sourceClosureOrdinal(d) }, { op: "i32.eq" }];
}
/** After a closure-root proof, leave the current block for any builtin metadata layout,
 * including unauthenticated carriers. Only the fallthrough is a source closure. */
export function branchOnBuiltinMetadata(d: Pick<BuiltinFunctionBodyOperands, "entries">, candidate: number): Instr[] {
  const metadataTypes = new Set(d.entries.map((entry) => entry.metadataTypeIdx));
  return [...metadataTypes].flatMap((typeIdx): Instr[] => [
    get(candidate),
    { op: "ref.test", typeIdx },
    { op: "br_if", depth: 0 },
  ]);
}
/** The immutable metadata id selects a bucket, never an ordinal. Keep the
 * complete identity check and original order even for colliding ids. Limit
 * branch depth independently of catalog size and the range of sparse ids. */
function dispatchBuiltinOrdinal(d: BuiltinFunctionBodyOperands): Instr[] {
  const size = 2 ** Math.min(6, Math.ceil(Math.log2(Math.max(1, d.entries.length))));
  const buckets = Array.from({ length: size }, (): Instr[] => []);
  const select: Instr[] = [];
  for (const typeIdx of new Set(d.entries.map((entry) => entry.metadataTypeIdx))) {
    select.push(
      get(1),
      { op: "ref.test", typeIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          get(1),
          { op: "ref.cast", typeIdx },
          { op: "struct.get", typeIdx, fieldIdx: BFN_ID_FIELD_IDX },
          { op: "br", depth: 1 },
        ],
      },
    );
  }
  // A closure without builtin metadata is a source function.
  select.push({ op: "i32.const", value: sourceClosureOrdinal(d) }, { op: "return" });
  let code: Instr[] = [
    { op: "block", blockType: { kind: "val", type: { kind: "i32" } }, body: select },
    { op: "i32.const", value: size - 1 },
    { op: "i32.and" },
    { op: "br_table", targets: buckets.map((_, i) => i), defaultDepth: size },
  ];
  for (const [index, entry] of d.entries.entries()) {
    const checks: Instr[] = [
      get(1),
      { op: "ref.test", typeIdx: entry.typeIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          get(1),
          { op: "ref.cast", typeIdx: entry.typeIdx },
          { op: "struct.get", typeIdx: entry.typeIdx, fieldIdx: BFN_ID_FIELD_IDX },
          { op: "i32.const", value: entry.metadataId },
          { op: "i32.eq" },
          get(1),
          { op: "ref.cast", typeIdx: entry.typeIdx },
          { op: "struct.get", typeIdx: entry.typeIdx, fieldIdx: BUILTIN_FUNCTION_REALM_FIELD },
          global(d.realm),
          { op: "ref.eq" },
          { op: "i32.and" },
          get(1),
          { op: "ref.cast", typeIdx: entry.typeIdx },
          global(entry.singleton),
          { op: "ref.eq" },
          { op: "i32.and" },
          get(1),
          { op: "ref.cast", typeIdx: entry.typeIdx },
          { op: "struct.get", typeIdx: entry.typeIdx, fieldIdx: CLOSURE_FUNC_FIELD_IDX },
          { op: "ref.test", typeIdx: entry.liftedTypeIdx },
          { op: "i32.and" },
          { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: index + 1 }, { op: "return" }] },
        ],
      },
    ];
    buckets[entry.metadataId & (size - 1)]!.push(...checks);
  }
  for (const bucket of buckets) {
    code = [
      { op: "block", blockType: { kind: "empty" }, body: code },
      ...bucket,
      { op: "i32.const", value: 0 },
      { op: "return" },
    ];
  }
  return [{ op: "block", blockType: { kind: "empty" }, body: code }];
}
/**
 * The function-object ordinal of a value: a builtin entry's (1..n) when it is that entry's own singleton of this
 * realm, {@link sourceClosureOrdinal} for a source closure, 0 otherwise. A source closure is the closure root without
 * builtin metadata: every builtin carrier, a clone or forgery included, is a metadata subtype, and no source capture
 * layout can coincide with it (`requireSourceMetadataSeparation`), so the exclusion keeps forgeries out of both arms.
 */
export function buildBuiltinFunctionMatchDefinition(d: BuiltinFunctionBodyOperands): BuiltinFunctionDefinition {
  return {
    locals: [{ name: "candidate", type: { kind: "anyref" } }],
    body: [
      ...ensureBuiltinRealm(d),
      get(0),
      { op: "any.convert_extern" },
      { op: "local.tee", index: 1 },
      { op: "ref.test", typeIdx: d.rootTypeIdx },
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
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
function bagObject(kernel: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">, bag: readonly Instr[]): Instr[] {
  return [...bag, { op: "any.convert_extern" }, { op: "ref.cast", typeIdx: kernel.objectTypeIdx }];
}
const flagsOf = (kernel: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">): Instr => ({
  op: "struct.get",
  typeIdx: kernel.objectTypeIdx,
  fieldIdx: OBJECT_FLAGS_FIELD,
});

/**
 * Sets the {@link NOT_CONSTRUCTOR} bit of the bag that `bag` leaves (an externref; read twice, so a local's or a
 * global's field): a source function without [[Construct]], and (#7979) a built-in function the catalog does not mark
 * constructible.
 */
export function markNotConstructor(
  kernel: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">,
  bag: readonly Instr[],
): Instr[] {
  return markObjectFlag(kernel.objectTypeIdx, bag, NOT_CONSTRUCTOR);
}

/** (#7354 O2) IsConstructor of the function whose bag `bag` leaves: its not-a-constructor bit is clear. */
export function isConstructorBit(
  kernel: Pick<BuiltinFunctionBodyOperands, "objectTypeIdx">,
  bag: readonly Instr[],
): Instr[] {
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
  target: () => Instr[],
  define: FuncHandle,
  length: readonly Instr[],
  name: readonly Instr[],
): Instr[] {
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
function entryPrototype(d: BuiltinFunctionBodyOperands, entry: BuiltinFunctionEntryOperands): Instr[] {
  if (entry.behavior === "function-prototype") return [global(d.objectPrototype)];
  const linked =
    entry.prototype === "function-prototype" ? d.entries[0] : d.entries.find(({ id }) => id === entry.prototype);
  return [global(linked!.singleton), { op: "extern.convert_any" }];
}
export function buildBuiltinFunctionInitializer(d: BuiltinFunctionBodyOperands): BuiltinFunctionDefinition {
  const allocate: Instr[] = [
    { op: "struct.new", typeIdx: d.realmTypeIdx },
    { op: "global.set", index: d.realm },
    call(d.createNull),
    { op: "global.set", index: d.objectPrototype },
    ...d.entries.flatMap((entry): Instr[] => [
      { op: "ref.func", funcIdx: entry.lifted },
      { op: "i32.const", value: entry.userFormalCount },
      call(d.createNull),
      { op: "i32.const", value: 0 },
      { op: "i32.const", value: entry.metadataId },
      ...entryPrototype(d, entry),
      global(d.realm),
      { op: "ref.as_non_null" },
      ...structuredClone(entry.initialName),
      { op: "struct.new", typeIdx: entry.typeIdx },
      { op: "global.set", index: entry.singleton },
    ]),
    // (#7354 G1) The held families' prototype objects, once every entry they hold exists.
    ...realmFamilyAllocation(d),
  ];
  const seed: Instr[] = d.entries.flatMap((entry) => {
    const bag = (): Instr[] => [
      global(entry.singleton),
      { op: "ref.as_non_null" },
      { op: "struct.get", typeIdx: entry.typeIdx, fieldIdx: CLOSURE_BAG_FIELD_IDX },
    ];
    const body = buildFunctionLengthNameSeed(
      d,
      bag,
      d.defineDataBody,
      [{ op: "f64.const", value: entry.initialLength }],
      [...entry.initialName, { op: "extern.convert_any" }],
    );
    if (!entry.constructible) body.push(...markNotConstructor(d, bag()));
    // (#7354 P1) A method is Object.prototype's writable, non-enumerable, configurable data property, keyed by its name.
    if (entry.behavior === "object-prototype-method")
      body.push(
        global(d.objectPrototype),
        ...structuredClone(entry.initialName),
        { op: "extern.convert_any" },
        global(entry.singleton),
        { op: "extern.convert_any" },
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
        { op: "struct.set", typeIdx: d.objectTypeIdx, fieldIdx: OBJECT_FIELD.flags },
      );
    return body;
  });
  return {
    locals: d.globalObject ? [...TABLE_WALK_LOCALS] : [],
    body: [
      global(d.state),
      { op: "i32.const", value: -1 },
      { op: "i32.eq" },
      { op: "if", blockType: { kind: "empty" }, then: builtinFailure(d, 3) },
      global(d.state),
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
    body: [...ensureBuiltinRealm(d), global(entry.singleton), { op: "ref.as_non_null" }, { op: "extern.convert_any" }],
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
      { op: "extern.convert_any" },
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
  const body: Instr[] =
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
export function buildBuiltinFunctionCallDefinition(d: BuiltinFunctionBodyOperands): BuiltinFunctionDefinition {
  return {
    locals: [{ name: "ordinal", type: { kind: "i32" } }],
    body: [
      get(0),
      call(d.match),
      { op: "local.set", index: 3 },
      ...d.entries.flatMap((entry, ordinal): Instr[] => [
        get(3),
        { op: "i32.const", value: ordinal + 1 },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...builtinRoot(d),
            get(1),
            get(2),
            ...builtinRoot(d),
            { op: "struct.get", typeIdx: d.rootTypeIdx, fieldIdx: CLOSURE_FUNC_FIELD_IDX },
            { op: "ref.cast", typeIdx: entry.liftedTypeIdx },
            { op: "call_ref", typeIdx: entry.liftedTypeIdx },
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
): Instr[] {
  if (!Number.isSafeInteger(argument) || argument < 0) throw new Error("builtin argument: invalid index");
  return [
    get(vectorLocal),
    { op: "struct.get", typeIdx: d.vectorTypeIdx, fieldIdx: 0 },
    { op: "i32.const", value: argument },
    { op: "i32.gt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [
        get(vectorLocal),
        { op: "struct.get", typeIdx: d.vectorTypeIdx, fieldIdx: 1 },
        { op: "i32.const", value: argument },
        { op: "array.get", typeIdx: d.vectorArrayTypeIdx },
      ],
      else: [global(d.undefinedGlobal), { op: "extern.convert_any" }],
    },
  ];
}
/** A call's arguments, each an instruction sequence, and the free externref local their vector is built in. */
export interface BuiltinCallArguments {
  readonly vector: number;
  readonly values: readonly (readonly Instr[])[];
}
/**
 * Call(callee, receiver, args) of a built-in through the kernel's `callVector`, leaving the result. Without `args` the
 * new vector is passed as made.
 */
export function buildBuiltinVectorCall(
  d: Pick<BuiltinFunctionBodyOperands, "newVector" | "push" | "vectorTypeIdx" | "callVector">,
  callee: readonly Instr[],
  receiver: readonly Instr[],
  args?: BuiltinCallArguments,
): Instr[] {
  const tail: Instr[] = [
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: d.vectorTypeIdx },
    call(d.callVector),
  ];
  if (!args) return [...callee, ...receiver, call(d.newVector), ...tail];
  const { vector, values } = args;
  return [
    call(d.newVector),
    { op: "local.set", index: vector },
    ...values.flatMap((value): Instr[] => [get(vector), ...value, call(d.push)]),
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
  const ordinaryBag: Instr[] =
    slot === "bag"
      ? [
          get(0),
          { op: "any.convert_extern" },
          { op: "ref.test", typeIdx: d.objectTypeIdx },
          // Match used to ensure the realm even for an ordinary owner. A poisoned realm still throws.
          { op: "if", blockType: { kind: "empty" }, then: [...ensureBuiltinRealm(d), get(0), { op: "return" }] },
        ]
      : [];
  const body: Instr[] = [
    ...ordinaryBag,
    get(0),
    call(d.match),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: builtinFailure(d) },
  ];
  body.push(...builtinRoot(d), {
    op: "struct.get",
    typeIdx: d.rootTypeIdx,
    fieldIdx: slot === "bag" ? CLOSURE_BAG_FIELD_IDX : CLOSURE_ARITY_FIELD_IDX,
  });
  return { locals: [], body };
}

/** match authenticates the receiver and returns its entry ordinal, then one branch selects its layout. */
function builtinMetadataSlot(
  d: BuiltinFunctionBodyOperands,
  slot: "prototype" | "initialName",
): BuiltinFunctionDefinition {
  const empty = { kind: "empty" } as const;
  // Branch depths count outwards from entry zero, followed by the source and failure blocks.
  const source = d.entries.length;
  const invalid = source + 1;
  let dispatch: Instr[] = [
    get(0),
    call(d.match),
    { op: "br_table", targets: [invalid, ...d.entries.map((_, index) => index), source], defaultDepth: invalid },
  ];
  for (const entry of d.entries) {
    dispatch = [
      { op: "block", blockType: empty, body: dispatch },
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: entry.typeIdx },
      {
        op: "struct.get",
        typeIdx: entry.typeIdx,
        fieldIdx: slot === "prototype" ? BUILTIN_FUNCTION_PROTOTYPE_FIELD : BUILTIN_FUNCTION_INITIAL_NAME_FIELD,
      },
      ...(slot === "initialName" ? [{ op: "extern.convert_any" } as Instr] : []),
      { op: "return" },
    ];
  }
  const sourceValue: Instr[] = slot === "prototype" ? sourceClosurePrototype(d, [get(0)]) : [{ op: "unreachable" }];
  return {
    locals: [],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [{ op: "block", blockType: empty, body: dispatch }, ...sourceValue, { op: "return" }],
      },
      ...builtinFailure(d),
    ],
  };
}
