// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) The integer-indexed exotic object's internal methods (§10.4.5) in front of the realm's ordinary ones: a
 * kernel entry whose first parameter is the object gets an arm that answers a TypedArray's element key
 * (`js.object.typed-array-key`) before the ordinary body runs.
 *
 * [[Get]], [[Set]], [[HasProperty]], [[GetOwnProperty]]'s presence and [[Delete]] are answered from the elements. A
 * [[Set]] of a value that is no Number refuses by name: its ToNumber may call the program, which the kernel does not
 * (the IR converts first, `typedArrayElementWrite`). What the realm does not model of a TypedArray refuses by name
 * instead of answering as an ordinary object would: its own descriptors and definitions of element keys, its own-key
 * lists, its integrity levels, and a TypedArray as another object's [[Prototype]] (whose [[Get]] would read elements
 * the ordinary walk cannot see).
 */
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { f64Const as f64, i32Const as i32, ifEmpty, localGet as get } from "./emit-idioms.js";
import { carrierOf, isBranded, type CarrierOperands, type Definition } from "./realm-buffer-bodies.js";
import { isValidIndex } from "./realm-typed-array-bodies.js";

/**
 * How a TypedArray changes a kernel entry `(object, key, …)` or `(object, …)`; `prototype-unmodelled`, an entry
 * `(object, prototype)` whose prototype is one.
 */
export type TypedArrayAccess =
  | "get"
  | "set"
  | "has"
  | "delete"
  | "element-unmodelled"
  | "object-unmodelled"
  | "prototype-unmodelled";

export interface TypedArrayAccessOperands extends CarrierOperands {
  readonly key: FuncHandle;
  readonly elementGet: FuncHandle;
  readonly elementSet: FuncHandle;
  readonly isNumber: FuncHandle;
  readonly unboxNumber: FuncHandle;
  /** The named aborts: an element write of an unconverted value, and an internal method the realm does not model. */
  readonly unconvertedWrite: FuncHandle;
  readonly unmodelled: FuncHandle;
}

const [OBJECT, KEY, VALUE] = [0, 1, 2];
const PROTOTYPE = 1;
const abort = (handle: FuncHandle): Instr[] => [{ op: "call", funcIdx: handle }, { op: "unreachable" }];

/** The arm of `access` on an element key, whose f64 index (-1 past the elements) is in the local `index`. */
function elementArm(d: TypedArrayAccessOperands, access: TypedArrayAccess, index: number): Instr[] {
  const valid = isValidIndex(d, carrierOf(d, OBJECT), index);
  switch (access) {
    case "get":
      return [get(OBJECT), get(index), { op: "call", funcIdx: d.elementGet }];
    case "set":
      return [
        get(VALUE),
        { op: "call", funcIdx: d.isNumber },
        { op: "i32.eqz" },
        ifEmpty(abort(d.unconvertedWrite)),
        get(OBJECT),
        get(index),
        get(VALUE),
        { op: "call", funcIdx: d.unboxNumber },
        { op: "call", funcIdx: d.elementSet },
        i32(1),
      ];
    case "has":
      return valid;
    case "delete":
      return [...valid, { op: "i32.eqz" }];
    case "element-unmodelled":
    case "object-unmodelled":
    case "prototype-unmodelled":
      return abort(d.unmodelled);
  }
}

/**
 * `definition`, the body of a kernel entry with `params` parameters, behind the arm of `access`: where the object is a
 * realm TypedArray and the key names an element; for the two accesses without a key, where the operand is one.
 */
export function withTypedArrayAccess(
  d: TypedArrayAccessOperands,
  access: TypedArrayAccess,
  params: number,
  definition: Definition,
): Definition {
  if (access === "object-unmodelled" || access === "prototype-unmodelled") {
    const operand = access === "object-unmodelled" ? OBJECT : PROTOTYPE;
    return {
      ...definition,
      body: [...isBranded(d, operand, REALM_BRAND.typedArray), ifEmpty(abort(d.unmodelled)), ...definition.body],
    };
  }
  const index = params + definition.locals.length;
  return {
    locals: [...definition.locals, { name: "elementIndex", type: { kind: "f64" } }],
    body: [
      get(OBJECT),
      get(KEY),
      { op: "call", funcIdx: d.key },
      { op: "local.tee", index },
      f64(-2),
      { op: "f64.gt" },
      ifEmpty([...elementArm(d, access, index), { op: "return" }]),
      ...definition.body,
    ],
  };
}
