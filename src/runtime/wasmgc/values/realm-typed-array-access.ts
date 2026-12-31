// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) The integer-indexed exotic object's internal methods (§10.4.5) in front of the realm's ordinary ones: a
 * kernel entry whose first parameter is the object gets an arm that answers a TypedArray's element key
 * (`js.object.typed-array-key`), or (#9036) its integer index, before the ordinary body runs.
 *
 * [[Get]], [[Set]], [[HasProperty]], [[GetOwnProperty]] and [[Delete]] are answered from the elements; (#8902) the
 * descriptor and the own-key list where the kernel's own `ownDescriptor` and `ownKeys` ask for them
 * ({@link buildOwnElementDefinition}, {@link buildOwnElementCountDefinition}), so every walk over own keys sees them. A
 * [[Set]] of a value that is no Number, or (#8653) not of the TypedArray's [[ContentType]], refuses by name: its
 * conversion may call the program, which the kernel does not (the IR converts first, `typedArrayElementWrite`). What the
 * realm does not model of a TypedArray refuses by name instead of answering as an ordinary object would: a definition
 * of an element key that no step of the IR took (`defineTypedArrayElement` converts the value). (#9247) A TypedArray as
 * another object's [[Prototype]] is `realm-typed-array-chain.ts`'s.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { f64Const as f64, i32Const as i32, ifEmpty, localGet as get } from "./emit-idioms.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { isOfContentType } from "./realm-bigint-array-bodies.js";
import {
  carrierOf,
  isBranded,
  immutableTypeError,
  viewedBuffer,
  type CarrierOperands,
  type Definition,
} from "./realm-buffer-bodies.js";
import { whereViewsImmutable } from "./realm-immutable-buffer-bodies.js";
import { elementHolderArm, recordTypedArrayLink, type TypedArrayChainOperands } from "./realm-typed-array-chain.js";
import {
  ELEMENT_INDEX,
  INTEGRITY,
  isValidIndex,
  liveElementCount,
  type RealmTypedArrayOperands,
} from "./realm-typed-array-bodies.js";

/** The entries that link an object to a [[Prototype]], by the parameter it is. */
export const PROTOTYPE_LINK = { "prototype-of-new": 0, "prototype-of-object": 1 } as const;

/** How a TypedArray changes a kernel entry `(object, key, …)` or `(object, …)`. */
export type TypedArrayAccess =
  | "get"
  | "set"
  | "has"
  | "has-own"
  | "delete"
  | "integrity"
  | "element-unmodelled"
  | keyof typeof PROTOTYPE_LINK;

/** What the write of a converted value to an element reads. */
export interface ElementSetOperands extends CarrierOperands {
  readonly elementSet: FuncHandle;
  readonly isNumber: FuncHandle;
  readonly unboxNumber: FuncHandle;
  /** (#8653) Where the realm holds the BigInt arrays: a BigInt's test and the write of a value of either content type. */
  readonly bigints?: { readonly isBigInt: FuncHandle; readonly convertedSet: FuncHandle };
  /** The named abort of an element write of an unconverted value. */
  readonly unconvertedWrite: FuncHandle;
}

export interface TypedArrayAccessOperands extends ElementSetOperands {
  readonly key: FuncHandle;
  readonly elementGet: FuncHandle;
  /** The named abort of an internal method the realm does not model. */
  readonly unmodelled: FuncHandle;
  /** (#8902) {@link buildElementIntegrityDefinition}, where the program sets an integrity level. */
  readonly integrity?: FuncHandle;
  /** (#9247) Where the program links objects to a [[Prototype]]. */
  readonly chain?: TypedArrayChainOperands;
}

const [OBJECT, KEY, VALUE] = [0, 1, 2];
const abort = (handle: FuncHandle): NeutralInstr[] => [{ op: "call", funcIdx: handle }, { op: "unreachable" }];

/** The [[Set]] arm: the write of a value the TypedArray's element holds as it is, else the named abort. */
function elementSetArm(d: ElementSetOperands, index: number): NeutralInstr[] {
  const { isNumber, bigints } = d;
  const [test, write]: readonly [NeutralInstr[], NeutralInstr[]] = bigints
    ? [
        isOfContentType(d, { isNumber, isBigInt: bigints.isBigInt }, OBJECT, VALUE),
        [{ op: "call", funcIdx: bigints.convertedSet }],
      ]
    : [
        [get(VALUE), { op: "call", funcIdx: isNumber }],
        [
          { op: "call", funcIdx: d.unboxNumber },
          { op: "call", funcIdx: d.elementSet },
        ],
      ];
  return [
    ...test,
    { op: "i32.eqz" },
    ifEmpty(abort(d.unconvertedWrite)),
    get(OBJECT),
    get(index),
    get(VALUE),
    ...write,
    i32(1),
  ];
}

/** What the own-property bodies below read: the TypedArrays' operands, the key's test and an element's [[Get]]. */
export interface OwnElementOperands extends RealmTypedArrayOperands {
  readonly key: FuncHandle;
  readonly elementGet: FuncHandle;
}

/** What {@link buildOwnElementDefinition} answers of a key: the TypedArray's element, none, or no element key. */
export const OWN_ELEMENT = { absent: 0, present: 1, ordinary: 2 } as const;

/**
 * (#8902) `(object, key) -> (status, value)`: [[GetOwnProperty]] of a TypedArray's element key (§10.4.5.1), whose
 * attributes are fixed: an {@link OWN_ELEMENT} status and the element, `undefined` where there is none.
 */
export function buildOwnElementDefinition(d: OwnElementOperands): Definition {
  const index = 2;
  return {
    locals: [{ name: "index", type: { kind: "f64" } }],
    body: [
      get(OBJECT),
      get(KEY),
      { op: "call", funcIdx: d.key },
      { op: "local.tee", index },
      f64(-2),
      { op: "f64.eq" },
      ifEmpty([i32(OWN_ELEMENT.ordinary), ...d.undefinedValue, { op: "return" }]),
      // An invalid index is absent, and an element's [[Get]] answers `undefined` of it. The statuses are the test's.
      ...isValidIndex(d, carrierOf(d, OBJECT), index),
      get(OBJECT),
      get(index),
      { op: "call", funcIdx: d.elementGet },
    ],
  };
}

/**
 * `definition`, the kernel's `ownDescriptor` `(object, key) -> (present, word, value, getter, setter)`, behind the
 * answer of `ownElement` ({@link buildOwnElementDefinition}) for a TypedArray's element key.
 * (#9725) `isImmutable` tells the elements that no write changes, in a realm that can have one.
 */
export function withOwnElement(
  definition: Definition,
  ownElement: { readonly answer: FuncHandle; readonly isImmutable?: FuncHandle } | undefined,
  undefinedValue: NeutralInstr[],
): Definition {
  if (ownElement === undefined) return definition;
  const { answer, isImmutable } = ownElement;
  const mutable = i32(flags.writable | flags.enumerable | flags.configurable);
  const word: NeutralInstr[] =
    isImmutable === undefined
      ? [mutable]
      : [i32(flags.enumerable), mutable, get(OBJECT), { op: "call", funcIdx: isImmutable }, { op: "select" }];
  const [status, element] = [2 + definition.locals.length, 3 + definition.locals.length];
  return {
    locals: [
      ...definition.locals,
      { name: "elementStatus", type: { kind: "i32" } },
      { name: "element", type: { kind: "externref" } },
    ],
    body: [
      get(OBJECT),
      get(KEY),
      { op: "call", funcIdx: answer },
      { op: "local.set", index: element },
      { op: "local.tee", index: status },
      i32(OWN_ELEMENT.ordinary),
      { op: "i32.ne" },
      ifEmpty([
        get(status),
        // The word of an absent key is 0.
        ...word,
        i32(0),
        get(status),
        { op: "select" },
        get(element),
        ...undefinedValue,
        ...undefinedValue,
        { op: "return" },
      ]),
      ...definition.body,
    ],
  };
}

/**
 * (#8902) `(object, key, value, word) -> defined`: the kernel's data define of a TypedArray's element key, 0 of any
 * other key. It throws the TypeError of an index the TypedArray has not, as every data define does where it fails. The
 * element takes a value of the TypedArray's [[ContentType]]; one that needs a conversion, which may call the program,
 * is a named abort, and so is a descriptor `word` other than CreateDataProperty's.
 */
export function buildElementDefineDefinition(
  d: RealmTypedArrayOperands & ElementSetOperands & Pick<TypedArrayAccessOperands, "key" | "unmodelled">,
): Definition {
  const [word, index] = [3, 4];
  return {
    locals: [{ name: "index", type: { kind: "f64" } }],
    body: [
      get(OBJECT),
      get(KEY),
      { op: "call", funcIdx: d.key },
      { op: "local.tee", index },
      f64(-2),
      { op: "f64.eq" },
      ifEmpty([i32(0), { op: "return" }]),
      get(word),
      f64(FULL_DATA_DESCRIPTOR),
      { op: "f64.ne" },
      ifEmpty(abort(d.unmodelled)),
      ...isValidIndex(d, carrierOf(d, OBJECT), index),
      { op: "i32.eqz" },
      ifEmpty(d.throwTypeError(ELEMENT_INDEX)),
      ...immutableTypeError(d, viewedBuffer(d, carrierOf(d, OBJECT))),
      ...elementSetArm(d, index),
    ],
  };
}

/** (#8902) `(object) -> count`: how many integer indices [[OwnPropertyKeys]] (§10.4.5.7) lists; 0 of no TypedArray. */
export const buildOwnElementCountDefinition = (d: CarrierOperands): Definition => ({
  locals: [],
  body: [
    ...isBranded(d, OBJECT, REALM_BRAND.typedArray),
    { op: "i32.eqz" },
    ifEmpty([i32(0), { op: "return" }]),
    ...liveElementCount(d, carrierOf(d, OBJECT)),
  ],
});

/**
 * (#8902) `(object, frozen)`: SetIntegrityLevel (§7.3.15) of a TypedArray up to its elements: [[PreventExtensions]], then
 * the TypeError where it has one, as an element's `configurable` cannot be false: (#9725) but for one of an immutable
 * buffer, whose attributes have no other values. Nothing for any other object. The caller has refused a view that is not
 * of a fixed length (`preventExtensionsOf`).
 */
export function buildElementIntegrityDefinition(d: RealmTypedArrayOperands, preventExtensions: FuncHandle): Definition {
  const frozen = 1;
  const view = carrierOf(d, OBJECT);
  return {
    locals: [],
    body: [
      ...isBranded(d, OBJECT, REALM_BRAND.typedArray),
      { op: "i32.eqz" },
      ifEmpty([{ op: "return" }]),
      get(OBJECT),
      { op: "call", funcIdx: preventExtensions },
      { op: "drop" },
      ...whereViewsImmutable(d, view, [{ op: "return" }]),
      ...liveElementCount(d, view),
      ifEmpty([
        get(frozen),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: d.throwTypeError(INTEGRITY.frozen),
          else: d.throwTypeError(INTEGRITY.sealed),
        },
      ]),
    ],
  };
}

/** The arm of `access` on an element key, whose f64 index (-1 past the elements) is in the local `index`. */
function elementArm(
  d: TypedArrayAccessOperands,
  access: Exclude<TypedArrayAccess, "integrity" | keyof typeof PROTOTYPE_LINK>,
  index: number,
): NeutralInstr[] {
  const valid = isValidIndex(d, carrierOf(d, OBJECT), index);
  switch (access) {
    case "get":
      return [get(OBJECT), get(index), { op: "call", funcIdx: d.elementGet }];
    case "set":
      return [...whereViewsImmutable(d, carrierOf(d, OBJECT), [i32(0), { op: "return" }]), ...elementSetArm(d, index)];
    case "has":
    case "has-own":
      return valid;
    case "delete":
      return [...valid, { op: "i32.eqz" }];
    case "element-unmodelled":
      return abort(d.unmodelled);
  }
}

/**
 * `definition`, the body of a kernel entry with `params` parameters, behind the arm of `access`: where the object is a
 * realm TypedArray and the key, where the entry has one, names an element. (#8782) The arm stands after the
 * definition's `ordinaryHits`, the leading instructions that return only what is right for a TypedArray too. (#9036)
 * With `indexed`, the entry takes an integer index where others take a key, and that names an element of every TypedArray;
 * for any other object it asks the entry of the key, so only that one has the {@link elementHolderArm}.
 */
export function withTypedArrayAccess(
  d: TypedArrayAccessOperands,
  access: TypedArrayAccess,
  { params, indexed }: { readonly params: number; readonly indexed: boolean },
  definition: Definition & { readonly ordinaryHits?: number },
): Definition {
  if (access === "integrity")
    return { ...definition, body: [get(OBJECT), get(1), { op: "call", funcIdx: d.integrity! }, ...definition.body] };
  if (access === "prototype-of-new" || access === "prototype-of-object")
    return {
      ...definition,
      body: [...recordTypedArrayLink(d, d.chain!.linked, PROTOTYPE_LINK[access]), ...definition.body],
    };
  const { locals, body, ordinaryHits = 0 } = definition;
  const elementIndex = params + locals.length;
  const byKey: NeutralInstr[] = [
    get(OBJECT),
    get(KEY),
    { op: "call", funcIdx: d.key },
    { op: "local.tee", index: elementIndex },
    f64(-2),
    { op: "f64.gt" },
  ];
  const holder = elementIndex + 1;
  const inherits = !indexed && d.chain && (access === "get" || access === "has" || access === "set");
  const [test, index] = indexed ? [isBranded(d, OBJECT, REALM_BRAND.typedArray), KEY] : [byKey, elementIndex];
  return {
    locals: [
      ...locals,
      ...(indexed ? [] : [{ name: "elementIndex", type: { kind: "f64" } as const }]),
      ...(inherits ? [{ name: "elementHolder", type: { kind: "externref" } as const }] : []),
    ],
    body: [
      ...body.slice(0, ordinaryHits),
      ...test,
      ifEmpty([...elementArm(d, access, index), { op: "return" }]),
      ...(inherits ? elementHolderArm(d, d.chain!, access, holder) : []),
      ...body.slice(ordinaryHits),
    ],
  };
}
