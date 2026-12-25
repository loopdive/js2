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
import { f64Const as f64, i32Const as i32, ifEmpty, localGet as get, localSet as set } from "./emit-idioms.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { isBranded, type CarrierOperands, type Definition } from "./realm-buffer-bodies.js";

/** What the walk's end at a TypedArray reads. */
export interface ElementHolderOperands extends CarrierOperands {
  readonly objectTypeIdx: number;
  readonly key: FuncHandle;
  /** The kernel's `(object, key) -> (present, word, value, getter, setter)`. */
  readonly ownDescriptor: FuncHandle;
}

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
  const [cursor, holder] = [2, 3];
  /** `cursor` goes to its [[Prototype]]; no holder where it is no ordinary object, whose link is elsewhere. */
  const step: NeutralInstr[] = [
    get(cursor),
    { op: "value.to_object" },
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.eqz" },
    ifEmpty(noHolder),
    get(cursor),
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.proto },
    { op: "value.from_object" },
    set(cursor),
  ];
  const loop = (body: readonly NeutralInstr[]): NeutralInstr => ({
    op: "loop",
    blockType: { kind: "empty" },
    body: [...body],
  });
  return {
    locals: [
      { name: "cursor", type: { kind: "externref" } },
      { name: "holder", type: { kind: "externref" } },
    ],
    body: [
      get(OBJECT),
      set(cursor),
      loop([...step, ...isBranded(d, cursor, REALM_BRAND.typedArray), { op: "i32.eqz" }, { op: "br_if", depth: 0 }]),
      get(cursor),
      { op: "local.tee", index: holder },
      get(KEY),
      { op: "call", funcIdx: d.key },
      f64(-2),
      { op: "f64.eq" },
      ifEmpty(noHolder),
      get(OBJECT),
      set(cursor),
      loop([
        get(cursor),
        get(KEY),
        { op: "call", funcIdx: d.ownDescriptor },
        { op: "drop" },
        { op: "drop" },
        { op: "drop" },
        { op: "drop" },
        ifEmpty(noHolder),
        ...step,
        ...isBranded(d, cursor, REALM_BRAND.typedArray),
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
      ]),
      get(holder),
    ],
  };
}

/** The link of `prototype`, a parameter, to an object: where it is a TypedArray, the chains below may end at one. */
export const recordTypedArrayLink = (d: CarrierOperands, linked: number, prototype: number): NeutralInstr[] => [
  ...isBranded(d, prototype, REALM_BRAND.typedArray),
  ifEmpty([i32(1), { op: "global.set", index: linked }]),
];

/**
 * The arm of a kernel entry `(object, key, …)` where the walk ends at a TypedArray, which goes to the local `holder`.
 * [[Get]] and [[HasProperty]] answer from it. [[Set]] on the object itself is done where the TypedArray has no such
 * element; else it finds a writable property, and so goes on as below an object that has none.
 */
export function elementHolderArm(
  d: TypedArrayChainOperands,
  access: "get" | "has" | "set",
  holder: number,
): NeutralInstr[] {
  const own: NeutralInstr[] = [get(holder), get(KEY), { op: "call", funcIdx: d.ownElement }];
  const arms: Record<typeof access, NeutralInstr[]> = {
    get: [...own, set(holder), { op: "drop" }, get(holder), { op: "return" }],
    has: [...own, { op: "drop" }, { op: "return" }],
    set: [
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
