// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9247) A TypedArray on another object's prototype chain (§10.4.5.2, §10.4.5.4, §10.4.5.5). The ordinary walk of a
 * [[Get]], [[HasProperty]] or [[Set]] ends there for an element key, whether or not the TypedArray has the element:
 * its own prototypes are never asked. The kernel's walk does not see elements, so each of the three entries asks for
 * such a TypedArray before it runs. A global that the first link to a TypedArray sets keeps the question from
 * programs that make none.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { f64Const as f64, i32Const as i32, ifEmpty, localGet as get, localSet as set } from "./emit-idioms.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { carrierOf, isBranded, type CarrierOperands, type Definition } from "./realm-buffer-bodies.js";
import { whereViewsImmutable } from "./realm-immutable-buffer-bodies.js";

/** What the walk's end at a TypedArray reads: the kernel's walk, and what tells an element key of a carrier. */
export interface ElementHolderOperands extends CarrierOperands {
  readonly kernel: Pick<BuiltinFunctionPrototypeOperands, "objectTypeIdx" | "match" | "getPrototypeOf">;
  readonly key: FuncHandle;
  /** The kernel's `(object, key) -> (present, word, value, getter, setter)`. */
  readonly ownDescriptor: FuncHandle;
}

/** The entries whose walk an element key ends at a TypedArray. */
export type InheritedAccess = "get" | "has" | "set";

export interface TypedArrayChainOperands {
  /** The global that is 1 from the first link to a TypedArray on. */
  readonly linked: number;
  /** {@link buildElementHolderDefinition}. */
  readonly holder: FuncHandle;
  /** `(object, key) -> (status, element)` of a TypedArray's element key (`buildOwnElementDefinition`). */
  readonly ownElement: FuncHandle;
  readonly createNull: FuncHandle;
}

const [OBJECT, KEY] = [0, 1];
const noHolder: NeutralInstr[] = [{ op: "value.null" }, { op: "return" }];

/**
 * `(object, key) -> externref`: the TypedArray at which the walk for the element key `key` from `object` ends, null
 * where there is none, `key` is no element key of it, or an object before it has the property.
 */
export function buildElementHolderDefinition(d: ElementHolderOperands): Definition {
  const cursor = 2;
  const { objectTypeIdx, match, getPrototypeOf } = d.kernel;
  /**
   * `cursor` goes to its [[Prototype]]: an ordinary object's link, which most walks read alone, or a function's; a
   * carrier that is neither (a proxy, null) has no holder, as it answers by itself.
   */
  const object: NeutralInstr[] = [get(cursor), { op: "value.to_object" }];
  const step: NeutralInstr[] = [
    ...object,
    { op: "object.is", type: objectTypeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [
        ...object,
        { op: "object.as", type: objectTypeIdx },
        { op: "record.get", type: objectTypeIdx, field: OBJECT_FIELD.proto },
        { op: "value.from_object" },
      ],
      else: [
        get(cursor),
        { op: "call", funcIdx: match },
        { op: "i32.eqz" },
        ifEmpty(noHolder),
        get(cursor),
        { op: "call", funcIdx: getPrototypeOf },
      ],
    },
    set(cursor),
  ];
  /** `cursor` goes from `object` up to the first TypedArray, with `visit` at every object before it. */
  const walk = (visit: readonly NeutralInstr[]): NeutralInstr[] => [
    get(OBJECT),
    set(cursor),
    {
      op: "loop",
      blockType: { kind: "empty" },
      body: [
        ...visit,
        ...step,
        ...isBranded(d, cursor, REALM_BRAND.typedArray),
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
      ],
    },
  ];
  return {
    locals: [{ name: "cursor", type: { kind: "externref" } }],
    body: [
      ...walk([]),
      ...walk([
        get(cursor),
        get(KEY),
        { op: "call", funcIdx: d.ownDescriptor },
        { op: "drop" },
        { op: "drop" },
        { op: "drop" },
        { op: "drop" },
        ifEmpty(noHolder),
      ]),
      get(cursor),
      get(KEY),
      { op: "call", funcIdx: d.key },
      f64(-2),
      { op: "f64.eq" },
      ifEmpty(noHolder),
      get(cursor),
    ],
  };
}

/** The link of `prototype`, a parameter, to an object: where it is a TypedArray, the chains below may end at one. */
export const recordTypedArrayLink = (
  d: Pick<CarrierOperands, "bufferTypeIdx">,
  linked: number,
  prototype: number,
): NeutralInstr[] => [
  ...isBranded(d, prototype, REALM_BRAND.typedArray),
  ifEmpty([i32(1), { op: "global.set", index: linked }]),
];

/**
 * The arm of a kernel entry `(object, key, …)` where the walk ends at a TypedArray, which goes to the local `holder`.
 * [[Get]] and [[HasProperty]] answer from it. [[Set]] fails where its buffer is immutable (#9725), and on the object
 * itself is done where the TypedArray has no such element; else it finds a writable property, and so goes on with the
 * walk of a fresh object that has none: the write itself is to the entry's receiver, another parameter.
 */
export function elementHolderArm(
  carriers: CarrierOperands,
  d: TypedArrayChainOperands,
  access: InheritedAccess,
  holder: number,
): NeutralInstr[] {
  const own: NeutralInstr[] = [get(holder), get(KEY), { op: "call", funcIdx: d.ownElement }];
  const arms: Record<InheritedAccess, NeutralInstr[]> = {
    get: [...own, set(holder), { op: "drop" }, get(holder), { op: "return" }],
    has: [...own, { op: "drop" }, { op: "return" }],
    set: [
      ...whereViewsImmutable(carriers, carrierOf(carriers, holder), [i32(0), { op: "return" }]),
      ...own,
      { op: "drop" },
      { op: "i32.eqz" },
      ifEmpty([i32(1), { op: "return" }]),
      { op: "call", funcIdx: d.createNull },
      set(OBJECT),
    ],
  };
  return [
    { op: "global.get", index: d.linked },
    ifEmpty([
      get(OBJECT),
      get(KEY),
      { op: "call", funcIdx: d.holder },
      { op: "local.tee", index: holder },
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty(arms[access]),
    ]),
  ];
}
