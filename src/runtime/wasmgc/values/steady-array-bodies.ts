// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9680) What a loop that only reads arrays asks in a program with typed arrays, in front of it and for each element:
 * whether a value is a dense array or a typed array, its length, and the Number at an index.
 */
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { type DenseArrayTypes, denseLength, denseLocals, requireDense } from "./dense-array-bodies.js";
import { localGet as get } from "./emit-idioms.js";
import { buildDenseNumber } from "./one-step-access-bodies.js";

type Definition = { locals: LocalDef[]; body: NeutralInstr[] };

export interface SteadyArrayOperands {
  /** The realm's ordinary array, where it holds one. */
  readonly dense?: DenseArrayTypes;
  readonly boxedNumberTypeIdx: TypeHandle;
  /** `js.object.typed-array-held-length`, `-elements` and `-read`. */
  readonly held: { readonly length: FuncHandle; readonly elements: FuncHandle; readonly read: FuncHandle };
}

const receiver: NeutralInstr[] = [get(0), { op: "value.to_object" }];

/** `ofDense` of the value where it is a dense array, else what `typed` answers for it. */
function denseOr(
  { dense }: SteadyArrayOperands,
  typed: FuncHandle,
  ofDense: (dense: DenseArrayTypes, at: ReturnType<typeof denseLocals>["at"]) => NeutralInstr[],
): Definition {
  const otherwise: NeutralInstr[] = [get(0), { op: "call", funcIdx: typed }];
  if (!dense) return { locals: [], body: otherwise };
  const { at, locals } = denseLocals(dense, 1);
  const body: NeutralInstr[] = [...requireDense(dense, receiver, at), ...ofDense(dense, at), { op: "return" }];
  return { locals, body: [{ op: "block", blockType: { kind: "empty" }, body }, ...otherwise] };
}

/** `js.object.steady-length(value) -> length: i32`: that of a dense array or a typed array of Numbers, else -1. */
export const buildSteadyLength = (d: SteadyArrayOperands): Definition =>
  denseOr(d, d.held.length, (dense, at) => [get(at.array), ...denseLength(dense)]);

/** `js.object.steady-elements(array) -> elements`: of an array that {@link buildSteadyLength} found a length for. */
export const buildSteadyElements = (d: SteadyArrayOperands): Definition =>
  denseOr(d, d.held.elements, (_, at) => [get(at.elements), { op: "value.from_object" }]);

/** `js.object.steady-number(elements, index: i32) -> number`: of {@link buildSteadyElements}, NaN where there is none. */
export function buildSteadyNumber({ dense, boxedNumberTypeIdx, held }: SteadyArrayOperands): Definition {
  const ofTyped: NeutralInstr[] = [get(0), get(1), { op: "call", funcIdx: held.read }];
  if (!dense) return { locals: [], body: ofTyped };
  const { locals, body: ofDense } = buildDenseNumber(dense, boxedNumberTypeIdx);
  return {
    locals,
    body: [
      ...receiver,
      { op: "object.is", type: dense.elementsTypeIdx },
      { op: "if", blockType: { kind: "val", type: { kind: "f64" } }, then: ofDense, else: ofTyped },
    ],
  };
}
