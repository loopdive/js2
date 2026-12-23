// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 G1) The kernel's part of an intrinsic family the realm holds (the Error family, (#7350 B3a) the wrapper
 * constructors): its ordinary objects (the prototypes), created when the realm initializes; the catalog's own
 * properties of its members and objects, and the identity mark of a member the catalog models only as an identity; and
 * the creation of an error, which the realm's own TypeError and a program's `new X(m)` share.
 *
 * An error is an ordinary object of the realm: [[Prototype]] its constructor's prototype, an own non-enumerable
 * `message` when one was given (§20.5.1.1 step 3), and the [[ErrorData]] bit of the object's flags, which only
 * `Object.prototype.toString` reads (§20.1.3.6 step 9).
 */
import type { FuncHandle, Instr, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import {
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  asOrdinaryObject,
  clearObjectFlag,
  brandNumber,
  markBrand,
  markObjectFlag,
  objectFlags,
} from "./ordinary-object-descriptor-common.js";
import { kernelGetInto } from "./kernel-get-body.js";
import type { GlobalObjectEnumeration } from "../../../shared/contracts/provided-global-name.js";
import { BUILTIN_FIXED_FLAG, BUILTIN_GUARDED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";

/**
 * A family property: a string, a number, a well-known symbol, a realm entry or object by catalog id, or an accessor
 * whose halves are realm entries, (#7739) its setter absent for a getter-only one.
 */
export interface RealmFamilyProperty {
  readonly key: string | number;
  readonly value:
    | { readonly kind: "undefined" }
    | { readonly kind: "well-known-symbol"; readonly id: number }
    | { readonly kind: "string"; readonly value: string }
    | { readonly kind: "number"; readonly value: number }
    | { readonly kind: "boolean"; readonly value: boolean }
    | { readonly kind: "intrinsic"; readonly id: string }
    | { readonly kind: "accessor"; readonly get: string; readonly set?: string };
  readonly writable: boolean;
  readonly configurable: boolean;
  /** (#7709) The console's methods. */
  readonly enumerable?: true;
}
export interface RealmFamilyOperands {
  readonly objectTypeIdx: number;
  /** The global holding the realm's Object.prototype. */
  readonly objectPrototype: number;
  readonly createWithPrototype: FuncHandle;
  readonly defineDataBody: FuncHandle;
  /** (#7489) The kernel's accessor define `(object, key, getter, setter, word) -> object`. */
  readonly defineAccessorBody: FuncHandle;
  readonly boxNumber: FuncHandle;
  readonly boxFamilySymbol?: FuncHandle;
  /** A realm string literal as an externref. */
  readonly text: (value: string) => Instr[];
  readonly entries: readonly {
    readonly id: string;
    readonly typeIdx: number;
    readonly singleton: number;
    readonly properties: readonly RealmFamilyProperty[];
    /** (#7350 B3a) The catalog models only the entry's identity (`NativeRealmIntrinsic.identityOnly`). */
    readonly identityOnly?: true;
    /** (#7580) The entry's own properties never change (`NativeRealmIntrinsic.fixed`). */
    readonly fixed?: true;
  }[];
  /** The family's ordinary objects, each after the one it links to (`object-prototype`: the realm's). */
  readonly objects: readonly {
    readonly id: string;
    readonly global: number;
    readonly prototype: string | null;
    /** (#7561) A wrapper prototype's primitive data (`NativeRealmIntrinsic.primitiveData`). */
    readonly primitiveData?: string | number | boolean;
    /** (#7352) %Array.prototype%, itself an array. */
    readonly array?: true;
    readonly properties: readonly RealmFamilyProperty[];
    /** (#7609) The catalog models only the object's identity (the global object). */
    readonly identityOnly?: true;
    /** (#7826) The object's own properties never change (`NativeRealmIntrinsic.fixed`). */
    readonly fixed?: true;
    /** (#8150) The object carries the guard mark until a write changes it (`NativeRealmIntrinsic.guarded`). */
    readonly guarded?: true;
    /** (#7739) With `identityOnly`: the function that aborts, its name naming this object. */
    readonly unmodelledAbort?: FuncHandle;
    readonly scriptProperties?: readonly string[];
    /** (#7372 slice 3) With the global object: keys no realm property answers, until a write creates one. */
    readonly createdProperties?: readonly string[];
    /** (#8045, #8143) With the global object, where its own keys are known: those beyond the ones stored on it. */
    readonly globalEnumeration?: GlobalObjectEnumeration;
  }[];
  /** (#7574) The root's properties whose value is a held family member (`constructor`, the held methods). */
  readonly rootProperties: readonly RealmFamilyProperty[];
  /** (#7561) Where the realm holds a wrapper prototype: the wrapper `id` of `primitiveData` over `prototype`. */
  readonly wrapperAllocation?: (id: string, primitiveData: string | number | boolean, prototype: Instr[]) => Instr[];
}

const global = (index: number): Instr => ({ op: "global.get", index });
const asObject = (d: Pick<RealmFamilyOperands, "objectTypeIdx">): Instr[] => asOrdinaryObject(d.objectTypeIdx);

/** The externref of the realm's entry or object `id` (`object-prototype`: the realm's root). */
function intrinsic(d: RealmFamilyOperands, id: string): Instr[] {
  if (id === "object-prototype") return [global(d.objectPrototype)];
  const object = d.objects.find((row) => row.id === id);
  if (object) return [global(object.global)];
  const entry = d.entries.find((row) => row.id === id);
  if (!entry) throw new Error(`realm family: no entry or object ${id}`);
  return [global(entry.singleton), { op: "ref.as_non_null" }, { op: "extern.convert_any" }];
}

/** A data property's whole descriptor word, every field present. */
const word = (property: Pick<RealmFamilyProperty, "writable" | "configurable" | "enumerable">): number =>
  (property.writable ? flags.writable : 0) |
  (property.enumerable ? flags.enumerable : 0) |
  (property.configurable ? flags.configurable : 0) |
  flags.writableSpecified |
  flags.enumerableSpecified |
  flags.configurableSpecified |
  flags.hasValue;

/** (#7489) A non-enumerable accessor property's whole descriptor word, both halves present. */
const accessorWord = (property: Pick<RealmFamilyProperty, "configurable">): number =>
  (property.configurable ? flags.configurable : 0) |
  flags.enumerableSpecified |
  flags.configurableSpecified |
  flags.getterSpecified |
  flags.setterSpecified;

/**
 * (#8130) The held objects whose [[Prototype]] is a realm entry (%GeneratorFunction.prototype%'s, Function.prototype):
 * each object's global and its parent entry's singleton. An `$Object`'s link holds only an ordinary object, so theirs
 * stays null and unresolved (no known-null mark), and the kernel's parent step answers the entry.
 */
export function entryLinkedObjects(
  d: Pick<RealmFamilyOperands, "objects" | "entries">,
): readonly { readonly object: number; readonly entry: number }[] {
  return d.objects.flatMap(({ global, prototype }) => {
    const parent = d.entries.find(({ id }) => id === prototype);
    return parent ? [{ object: global, entry: parent.singleton }] : [];
  });
}

/**
 * Each object, linked to the realm's Object.prototype or to an object created before it, into its global; (#7561) an
 * object with primitive data is a wrapper; (#8130) one linked to an entry is created with an unresolved link, (#8547) one
 * without a prototype with the known-null link.
 */
export function realmFamilyAllocation(d: RealmFamilyOperands): Instr[] {
  const entryLinked = new Set(entryLinkedObjects(d).map(({ object }) => object));
  return d.objects.flatMap((object): Instr[] => {
    const unresolved = entryLinked.has(object.global);
    const linked = !unresolved && object.prototype !== null;
    const prototype = linked ? intrinsic(d, object.prototype) : [{ op: "ref.null", typeIdx: d.objectTypeIdx } as Instr];
    const created =
      object.primitiveData === undefined
        ? [...prototype, ...(linked ? asObject(d) : []), { op: "call", funcIdx: d.createWithPrototype } as Instr]
        : d.wrapperAllocation!(object.id, object.primitiveData, prototype);
    return [
      ...created,
      { op: "global.set", index: object.global },
      ...(object.array ? markBrand(d.objectTypeIdx, [global(object.global)], flags.arrayExotic) : []),
      ...(unresolved ? clearObjectFlag(d.objectTypeIdx, [global(object.global)], flags.nullPrototype) : []),
    ];
  });
}

type RealmSeedOperands = RealmFamilyOperands & {
  readonly undefinedGlobal: number;
  readonly boxedBooleanTypeIdx: TypeHandle;
};

/**
 * The externref of `property`'s value; (#7489) an accessor's getter's, then its setter's, or (#7739) for a getter-only
 * one the descriptor body's absent-setter slot (`ref.null.extern`, not JavaScript `undefined`).
 */
function value(d: RealmSeedOperands, property: RealmFamilyProperty): Instr[] {
  switch (property.value.kind) {
    case "undefined":
      return [global(d.undefinedGlobal), { op: "extern.convert_any" }];
    case "string":
      return d.text(property.value.value);
    case "well-known-symbol":
      return internedSymbol(d.boxFamilySymbol, property.value.id);
    case "number":
      return [
        { op: "f64.const", value: property.value.value },
        { op: "call", funcIdx: d.boxNumber },
      ];
    case "boolean":
      return [
        { op: "i32.const", value: Number(property.value.value) },
        { op: "struct.new", typeIdx: d.boxedBooleanTypeIdx },
        { op: "extern.convert_any" },
      ];
    case "intrinsic":
      return intrinsic(d, property.value.id);
    case "accessor": {
      const { get, set } = property.value;
      return [...intrinsic(d, get), ...(set === undefined ? [{ op: "ref.null.extern" } as Instr] : intrinsic(d, set))];
    }
  }
}

function internedSymbol(box: FuncHandle | undefined, id: number): Instr[] {
  if (box === undefined) throw new Error("realm family: well-known symbol needs the native symbol carrier");
  return [
    { op: "i32.const", value: id },
    { op: "call", funcIdx: box },
  ];
}

/** Define `property` on the storage `target` leaves. */
function define(d: RealmSeedOperands, target: readonly Instr[], property: RealmFamilyProperty): Instr[] {
  const accessor = property.value.kind === "accessor";
  return [
    ...target,
    ...(typeof property.key === "string" ? d.text(property.key) : internedSymbol(d.boxFamilySymbol, property.key)),
    ...value(d, property),
    { op: "f64.const", value: accessor ? accessorWord(property) : word(property) },
    { op: "call", funcIdx: accessor ? d.defineAccessorBody : d.defineDataBody },
    { op: "drop" },
  ];
}

/**
 * The members' own properties (on their bags), then the objects', then (#7574) the root's; last, once nothing more is
 * defined on it, (#7350 B3a) the identity mark on the bag of each identity-only member and (#7609) on each
 * identity-only object, (#7580) the fixed mark on each fixed member's bag and (#7826) on each fixed object, and
 * (#8150) the guard mark on each guarded object.
 */
export function realmFamilySeed(d: RealmSeedOperands): Instr[] {
  const bag = (entry: RealmFamilyOperands["entries"][number]): Instr[] => [
    global(entry.singleton),
    { op: "ref.as_non_null" },
    { op: "struct.get", typeIdx: entry.typeIdx, fieldIdx: CLOSURE_BAG_FIELD_IDX },
  ];
  const marks = (
    storage: Instr[],
    row: { readonly identityOnly?: true; readonly fixed?: true; readonly guarded?: true },
  ): Instr[] => [
    ...(row.identityOnly ? markObjectFlag(d.objectTypeIdx, storage, BUILTIN_IDENTITY_ONLY_FLAG) : []),
    ...(row.fixed ? markObjectFlag(d.objectTypeIdx, storage, BUILTIN_FIXED_FLAG) : []),
    ...(row.guarded ? markObjectFlag(d.objectTypeIdx, storage, BUILTIN_GUARDED_FLAG) : []),
  ];
  return [
    ...d.entries.flatMap((entry) => entry.properties.flatMap((property) => define(d, bag(entry), property))),
    ...d.objects.flatMap((object) => [
      ...object.properties.flatMap((property) => define(d, [global(object.global)], property)),
      ...(object.scriptProperties ?? []).flatMap((key): Instr[] => [
        global(object.global),
        ...d.text(key),
        global(d.undefinedGlobal),
        { op: "extern.convert_any" },
        { op: "f64.const", value: word({ writable: true, configurable: false }) | flags.enumerable },
        { op: "call", funcIdx: d.defineDataBody },
        { op: "drop" },
      ]),
    ]),
    ...d.rootProperties.flatMap((property) => define(d, [global(d.objectPrototype)], property)),
    ...d.entries.flatMap((entry) => marks(bag(entry), entry)),
    ...d.objects.flatMap((object) => marks([global(object.global)], object)),
  ];
}

export interface ErrorCreateOperands extends RealmFamilyOperands {
  readonly initializer: FuncHandle;
  /** Each held constructor's prototype object, by its selector (`NATIVE_ERROR_CONSTRUCTORS` order). */
  readonly prototypes: readonly { readonly selector: number; readonly global: number }[];
}

/**
 * `(message, selector) -> error`: OrdinaryCreateFromConstructor with the prototype of the constructor `selector`
 * (its `prototype` is read only and non-configurable, so it is that object), the [[ErrorData]] bit, and an own
 * `message` {writable, !enumerable, configurable} unless `message` is null (none was given). The caller has done
 * ToString.
 */
export function buildErrorCreateDefinition(d: ErrorCreateOperands): { locals: LocalDef[]; body: Instr[] } {
  const error = 2;
  return {
    locals: [{ name: "error", type: { kind: "externref" } }],
    body: [
      { op: "call", funcIdx: d.initializer },
      ...d.prototypes.flatMap(({ selector, global: prototype }): Instr[] => [
        { op: "local.get", index: 1 },
        { op: "i32.const", value: selector },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            global(prototype),
            ...asObject(d),
            { op: "call", funcIdx: d.createWithPrototype },
            { op: "local.set", index: error },
          ],
        },
      ]),
      ...markBrand(d.objectTypeIdx, [{ op: "local.get", index: error }], flags.errorData),
      { op: "local.get", index: 0 },
      { op: "ref.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        else: [
          { op: "local.get", index: error },
          ...d.text("message"),
          { op: "local.get", index: 0 },
          { op: "f64.const", value: word({ writable: true, configurable: true }) },
          { op: "call", funcIdx: d.defineDataBody },
          { op: "drop" },
        ],
        then: [],
      },
      { op: "local.get", index: error },
    ],
  };
}

/**
 * `js.object.has-brand(object, brand) -> i32`: whether an ordinary object (the caller tests the kind) has the realm
 * brand `brand` (`REALM_BRAND`, or `anyBrand` of several): `testBrand` for a brand known only here.
 */
export function buildHasBrandDefinition(d: { readonly objectTypeIdx: number }): { locals: LocalDef[]; body: Instr[] } {
  const brand: Instr = { op: "local.get", index: 1 };
  const flags = objectFlags(d.objectTypeIdx, [{ op: "local.get", index: 0 }]);
  return {
    locals: [],
    body: [
      ...brandNumber([brand]),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [...brandNumber(flags), brand, { op: "i32.eq" }],
        else: [...structuredClone(flags), brand, { op: "i32.and" }, { op: "i32.const", value: 0 }, { op: "i32.ne" }],
      },
    ],
  };
}

export interface ErrorToStringOperands {
  /** The kernel's [[Get]] `(object, key, receiver) -> (status, value)`. */
  readonly get: FuncHandle;
  readonly undefinedGlobal: number;
  readonly anyValueTypeIdx: number;
  readonly anyStrTypeIdx: number;
  readonly consStrTypeIdx: number;
  readonly text: (value: string) => Instr[];
}

/**
 * `js.object.error-to-string(object) -> string` (§20.5.3.4; the caller passes an object): `name` (undefined →
 * "Error") and `message` (undefined → ""), then the name alone, the message alone, or `name + ": " + message`.
 * ToString of a `name` or `message` that is neither a string nor undefined (a program wrote one) is the run-time abort:
 * the realm has no ToString of a number or an object, and a wrong text is never an answer.
 */
export function buildErrorToStringDefinition(d: ErrorToStringOperands): { locals: LocalDef[]; body: Instr[] } {
  const [name, message] = [1, 2];
  const string = (local: number): Instr[] => [
    { op: "local.get", index: local },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: d.anyStrTypeIdx },
  ];
  const length = (local: number): Instr[] => [
    ...string(local),
    { op: "struct.get", typeIdx: d.anyStrTypeIdx, fieldIdx: 0 },
  ];
  const isUndefined = (local: number): Instr[] => [
    { op: "local.get", index: local },
    { op: "any.convert_extern" },
    { op: "ref.test", typeIdx: d.anyValueTypeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        { op: "local.get", index: local },
        { op: "any.convert_extern" },
        { op: "ref.cast", typeIdx: d.anyValueTypeIdx },
        global(d.undefinedGlobal),
        { op: "ref.eq" },
      ],
      else: [{ op: "i32.const", value: 0 }],
    },
  ];
  const part = (key: string, local: number, absent: string): Instr[] => [
    ...kernelGetInto(d.get, [{ op: "local.get", index: 0 }, ...d.text(key), { op: "local.get", index: 0 }], local),
    ...isUndefined(local),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...d.text(absent), { op: "local.set", index: local }],
      else: [
        { op: "local.get", index: local },
        { op: "any.convert_extern" },
        { op: "ref.test", typeIdx: d.anyStrTypeIdx },
        { op: "i32.eqz" },
        { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
      ],
    },
  ];
  const returnIfEmpty = (local: number, other: number): Instr[] => [
    ...length(local),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "local.get", index: other }, { op: "return" }] },
  ];
  const separator: Instr[] = [
    ...d.text(": "),
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: d.anyStrTypeIdx },
  ];
  return {
    locals: [
      { name: "name", type: { kind: "externref" } },
      { name: "message", type: { kind: "externref" } },
    ],
    body: [
      ...part("name", name, "Error"),
      ...part("message", message, ""),
      ...returnIfEmpty(name, message),
      ...returnIfEmpty(message, name),
      // (name + ": ") + message, as two ropes: their lengths are the parts' sums.
      ...length(name),
      { op: "i32.const", value: 2 },
      { op: "i32.add" },
      ...length(message),
      { op: "i32.add" },
      ...length(name),
      { op: "i32.const", value: 2 },
      { op: "i32.add" },
      ...string(name),
      ...separator,
      { op: "struct.new", typeIdx: d.consStrTypeIdx },
      ...string(message),
      { op: "struct.new", typeIdx: d.consStrTypeIdx },
      { op: "extern.convert_any" },
    ],
  };
}
