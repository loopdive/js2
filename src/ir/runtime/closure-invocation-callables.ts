// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrFuncRef } from "../core/value-references.js";
import type { IrType } from "../core/types.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { closureInvocationKind, closureMethodArity } from "../core/closure-invocation-callables.js";
import type { IrRuntimeCallableDeclaration } from "./callable-declarations.js";

type ValueType = Extract<IrType, { kind: "val" }>;
const EXTERNAL: ValueType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "externref" }) });
const VECTOR: IrType = Object.freeze({ kind: "vec", elementType: EXTERNAL, nullable: false });
const F64: ValueType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "f64" }) });
/** Each named kind's parameters and results; a method's are its arity's carriers. */
const SIGNATURES = {
  "apply-vector": [[EXTERNAL, EXTERNAL, VECTOR], [EXTERNAL]],
  undefined: [[], [EXTERNAL]],
  receiver: [[], [EXTERNAL]],
  "install-builtin-caller": [[EXTERNAL], []],
  argument: [[EXTERNAL, F64], [EXTERNAL]],
  "argument-count": [[EXTERNAL], [F64]],
  "apply-arguments": [[EXTERNAL, EXTERNAL, EXTERNAL], [EXTERNAL]],
  arguments: [[EXTERNAL, F64, EXTERNAL], [EXTERNAL]],
  bind: [[EXTERNAL, EXTERNAL], [EXTERNAL]],
  bound: [[EXTERNAL], [EXTERNAL]],
  "argument-list": [[EXTERNAL, F64], [EXTERNAL]],
} as const satisfies Record<string, readonly [readonly IrType[], readonly IrType[]]>;

/**
 * (#7557, #7560) The built-in caller route's callables, each a function over carriers and numbers that the program
 * calls by name: its argument reads, Call over an argument vector, the vector splice, a bound function and its record,
 * and an array-like's list.
 */
export const BUILTIN_CALLER_CALLABLES = [
  "argument",
  "argument-count",
  "apply-arguments",
  "arguments",
  "bind",
  "bound",
  "argument-list",
] as const satisfies readonly (keyof typeof SIGNATURES)[];
export type BuiltinCallerCallable = (typeof BUILTIN_CALLER_CALLABLES)[number];
/** The Wasm parameters and results of the caller callable `kind`. */
export function builtinCallerCallableSignature(kind: BuiltinCallerCallable) {
  const [params, results]: readonly [readonly ValueType[], readonly ValueType[]] = SIGNATURES[kind];
  return { params: params.map((type) => type.val), results: results.map((type) => type.val) };
}

/**
 * Semantic signatures only. A matching spelling is not physical permission:
 * the consumer requires the complete current source allocation/slot join.
 */
export function irClosureInvocationCallableDeclaration(ref: IrFuncRef): IrRuntimeCallableDeclaration | undefined {
  if (ref.binding.kind !== "intrinsic") return undefined;
  const { symbol } = ref.binding;
  const kind = closureInvocationKind(symbol);
  if (!kind) return undefined;
  const [params, results] =
    kind === "method"
      ? [Array.from({ length: closureMethodArity(symbol)! + 2 }, () => EXTERNAL), [EXTERNAL]]
      : SIGNATURES[kind];
  return Object.freeze({
    feature: `js.closure.${kind}` as const,
    ref: irIntrinsicFuncRef(symbol),
    params: Object.freeze([...params]),
    results: Object.freeze([...results]),
  });
}
