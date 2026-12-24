// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) The integer-indexed exotic object's internal methods (§10.4.5) in front of the realm's ordinary ones: a
 * kernel entry whose first parameter is the object gets an arm that answers a TypedArray's element key
 * (`js.object.typed-array-key`) before the ordinary body runs.
 *
 * [[Get]], [[Set]], [[HasProperty]], [[GetOwnProperty]]'s presence and [[Delete]] are answered from the elements. A
 * [[Set]] of a value that is no Number, or (#8653) not of the TypedArray's [[ContentType]], refuses by name: its
 * conversion may call the program, which the kernel does not (the IR converts first, `typedArrayElementWrite`). What the
 * realm does not model of a TypedArray refuses by name instead of answering as an ordinary object would: its own
 * descriptors and definitions of element keys, its own-key lists, its integrity levels, and a TypedArray as another
 * object's [[Prototype]] (whose [[Get]] would read elements the ordinary walk cannot see).
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { f64Const as f64, i32Const as i32, ifEmpty, localGet as get } from "./emit-idioms.js";
import { isOfContentType } from "./realm-bigint-array-bodies.js";
import { carrierOf, isBranded, type CarrierOperands, type Definition } from "./realm-buffer-bodies.js";
import { isValidIndex } from "./realm-typed-array-bodies.js";

/** The entries that refuse a TypedArray outright, by the parameter it is: the object, or the prototype linked to it. */
const UNMODELLED = { "object-unmodelled": 0, "prototype-unmodelled": 1 } as const;

/** How a TypedArray changes a kernel entry `(object, key, …)` or `(object, …)`. */
export type TypedArrayAccess = "get" | "set" | "has" | "delete" | "element-unmodelled" | keyof typeof UNMODELLED;

export interface TypedArrayAccessOperands extends CarrierOperands {
  readonly key: FuncHandle;
  readonly elementGet: FuncHandle;
  readonly elementSet: FuncHandle;
  readonly isNumber: FuncHandle;
  readonly unboxNumber: FuncHandle;
  /** (#8653) Where the realm holds the BigInt arrays: a BigInt's test and the write of a value of either content type. */
  readonly bigints?: { readonly isBigInt: FuncHandle; readonly convertedSet: FuncHandle };
  /** The named aborts: an element write of an unconverted value, and an internal method the realm does not model. */
  readonly unconvertedWrite: FuncHandle;
  readonly unmodelled: FuncHandle;
}

const [OBJECT, KEY, VALUE] = [0, 1, 2];
const abort = (handle: FuncHandle): NeutralInstr[] => [{ op: "call", funcIdx: handle }, { op: "unreachable" }];

/** The [[Set]] arm: the write of a value the TypedArray's element holds as it is, else the named abort. */
function elementSetArm(d: TypedArrayAccessOperands, index: number): NeutralInstr[] {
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

/** The arm of `access` on an element key, whose f64 index (-1 past the elements) is in the local `index`. */
function elementArm(d: TypedArrayAccessOperands, access: TypedArrayAccess, index: number): NeutralInstr[] {
  const valid = isValidIndex(d, carrierOf(d, OBJECT), index);
  switch (access) {
    case "get":
      return [get(OBJECT), get(index), { op: "call", funcIdx: d.elementGet }];
    case "set":
      return elementSetArm(d, index);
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
 * realm TypedArray and (but for the {@link UNMODELLED}) the key names an element. (#8782) The arm stands after the
 * definition's `ordinaryHits`, the leading instructions that return only what is right for a TypedArray too.
 */
export function withTypedArrayAccess(
  d: TypedArrayAccessOperands,
  access: TypedArrayAccess,
  params: number,
  definition: Definition & { readonly ordinaryHits?: number },
): Definition {
  if (access in UNMODELLED)
    return {
      ...definition,
      body: [
        ...isBranded(d, UNMODELLED[access as keyof typeof UNMODELLED], REALM_BRAND.typedArray),
        ifEmpty(abort(d.unmodelled)),
        ...definition.body,
      ],
    };
  const { body, ordinaryHits = 0 } = definition;
  const index = params + definition.locals.length;
  return {
    locals: [...definition.locals, { name: "elementIndex", type: { kind: "f64" } }],
    body: [
      ...body.slice(0, ordinaryHits),
      get(OBJECT),
      get(KEY),
      { op: "call", funcIdx: d.key },
      { op: "local.tee", index },
      f64(-2),
      { op: "f64.gt" },
      ifEmpty([...elementArm(d, access, index), { op: "return" }]),
      ...body.slice(ordinaryHits),
    ],
  };
}
