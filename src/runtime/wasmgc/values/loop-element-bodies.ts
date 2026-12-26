// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9074, #9680) What a loop that only reads arrays asks in front of it and for each element: whether a value is a dense
 * array or a typed array, its length, and the Number at an index. A program that holds one kind alone tests for no other.
 */
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { type DenseArrayTypes, denseLength, denseLocals, nullable, requireDense } from "./dense-array-bodies.js";
import { f64Const, i32Const, ifEmpty, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { orElse } from "./one-step-access-bodies.js";

type Definition = { locals: LocalDef[]; body: NeutralInstr[] };

/** The arrays that a program may hold. */
export interface LoopArrays {
  readonly dense?: DenseArrayTypes;
  readonly typed?: TypedArrayReads;
}

export interface TypedArrayReads {
  /** `(value) -> f64`: the length of a value that may be a typed array, else NaN. */
  readonly length: FuncHandle;
  /** `(typedArray, index: i32) -> f64`: the Number at an index, NaN where there is none. */
  readonly element: FuncHandle;
}

const receiver: NeutralInstr[] = [get(0), { op: "value.to_object" }];

/** `(value) -> elements`: the sequence of a dense array, a typed array itself, null for anything else. */
export function buildDenseElements({ dense, typed }: LoopArrays): Definition {
  const otherwise: NeutralInstr[] = [typed ? get(0) : { op: "value.null" }];
  if (!dense) return { locals: [], body: otherwise };
  const { at, locals } = denseLocals(dense, 1);
  const elements: NeutralInstr[] = [
    ...requireDense(dense, receiver, at),
    get(at.elements),
    { op: "value.from_object" },
  ];
  return { locals, body: orElse(elements, otherwise) };
}

/** `(value) -> length: i32`: the length of a dense array or a typed array, -1 for anything else. */
export function buildDenseLength({ dense, typed }: LoopArrays): Definition {
  const array = dense && denseLocals(dense, 1);
  const locals: LocalDef[] = array?.locals ?? [];
  const length = 1 + locals.length;
  const otherwise: NeutralInstr[] = typed
    ? [
        get(0),
        { op: "call", funcIdx: typed.length },
        tee(length),
        { op: "i32.trunc_sat_f64_s" },
        i32Const(-1),
        get(length),
        get(length),
        { op: "f64.eq" },
        { op: "select" },
      ]
    : [i32Const(-1)];
  return {
    locals: typed ? [...locals, { name: "length", type: { kind: "f64" } }] : locals,
    body: array
      ? orElse([...requireDense(dense, receiver, array.at), get(array.at.array), ...denseLength(dense)], otherwise)
      : otherwise,
  };
}

/** `(elements, index: i32) -> f64`: the Number at an index of what {@link buildDenseElements} answers, else NaN. */
export function buildDenseNumber({ dense, typed }: LoopArrays, boxedNumberTypeIdx: TypeHandle): Definition {
  const ofTyped: NeutralInstr[] = typed
    ? [get(0), get(1), { op: "call", funcIdx: typed.element }]
    : [f64Const(Number.NaN)];
  if (!dense) return { locals: [], body: ofTyped };
  const [elements, element] = [2, 3];
  const held = (type: TypeHandle, number: NeutralInstr[]): NeutralInstr[] => [
    get(element),
    { op: "object.is", type },
    ifEmpty([get(element), { op: "object.as", type }, ...number, { op: "return" }]),
  ];
  const ofDense: NeutralInstr[] = [
    get(1),
    ...receiver,
    { op: "object.as", type: dense.elementsTypeIdx },
    tee(elements),
    { op: "sequence.length" },
    { op: "i32.lt_u" },
    ifEmpty([
      get(elements),
      get(1),
      { op: "sequence.get", type: dense.elementsTypeIdx },
      { op: "value.to_object" },
      set(element),
      ...held(SMALL_INTEGER, [{ op: "integer.unbox" }, { op: "f64.convert_i32_s" }]),
      ...held(boxedNumberTypeIdx, [{ op: "record.get", type: boxedNumberTypeIdx, field: 0 }]),
    ]),
    f64Const(Number.NaN),
  ];
  const isDense: NeutralInstr[] = [...receiver, { op: "object.is", type: dense.elementsTypeIdx }];
  return {
    locals: [
      { name: "elements", type: nullable(dense.elementsTypeIdx) },
      { name: "element", type: { kind: "anyref" } },
    ],
    body: typed
      ? [...isDense, { op: "if", blockType: { kind: "val", type: { kind: "f64" } }, then: ofDense, else: ofTyped }]
      : ofDense,
  };
}
