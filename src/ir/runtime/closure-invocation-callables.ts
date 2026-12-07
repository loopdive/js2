// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrFuncRef } from "../core/value-references.js";
import type { IrType } from "../core/types.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { closureInvocationKind, closureMethodArity, publishExtrasArity } from "../core/closure-invocation-callables.js";
import type { IrRuntimeCallableDeclaration } from "./callable-declarations.js";

type ValueType = Extract<IrType, { kind: "val" }>;
const EXTERNAL: ValueType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "externref" }) });
const VECTOR: IrType = Object.freeze({ kind: "vec", elementType: EXTERNAL, nullable: false });
const scalar = (kind: "f64" | "i32"): ValueType => Object.freeze({ kind: "val", val: Object.freeze({ kind }) });
/** The fixed callables' signatures; a method's follows from its arity. */
const FIXED = {
  "apply-vector": { params: [EXTERNAL, EXTERNAL, VECTOR], results: [EXTERNAL] },
  undefined: { params: [], results: [EXTERNAL] },
  receiver: { params: [], results: [EXTERNAL] },
  // (#7562) The count protocol: the entry read (`arguments.length`) and a direct call's publication.
  "arguments-length": { params: [], results: [scalar("f64")] },
  "publish-argc": { params: [scalar("i32")], results: [] },
  "argument-extra": { params: [scalar("i32")], results: [EXTERNAL] },
  "extras-vector": { params: [], results: [EXTERNAL] },
  // (#7844) The new.target protocol: [[Construct]]'s record of its callee, and an observer's take of it.
  "publish-construct": { params: [EXTERNAL], results: [] },
  "take-new-target": { params: [EXTERNAL], results: [EXTERNAL] },
  // (#7557) The realm's built-in caller: its installation, and its reads of the argument vector.
  "install-builtin-caller": { params: [EXTERNAL], results: [] },
  argument: { params: [EXTERNAL, scalar("f64")], results: [EXTERNAL] },
  "argument-count": { params: [EXTERNAL], results: [scalar("f64")] },
  // (#7560) Call over an argument vector, the vector splice, a bound function and its record, an array-like's list.
  "apply-arguments": { params: [EXTERNAL, EXTERNAL, EXTERNAL], results: [EXTERNAL] },
  arguments: { params: [EXTERNAL, scalar("f64"), EXTERNAL], results: [EXTERNAL] },
  // (#7914) A method call's arguments as a vector, for a realm algorithm shared with the caller.
  "vector-of": { params: [EXTERNAL, EXTERNAL, EXTERNAL, scalar("f64")], results: [EXTERNAL] },
  bind: { params: [EXTERNAL, EXTERNAL], results: [EXTERNAL] },
  bound: { params: [EXTERNAL], results: [EXTERNAL] },
  "argument-list": { params: [EXTERNAL, scalar("f64")], results: [EXTERNAL] },
} as const satisfies Record<string, { readonly params: readonly IrType[]; readonly results: readonly IrType[] }>;

/**
 * (#7557, #7560) The built-in caller route's callables, each a function over carriers and numbers that the program
 * calls by name: its argument reads, Call over an argument vector, the vector splice, (#7914) a vector of a call's
 * arguments, a bound function and its record, and an array-like's list.
 */
export const BUILTIN_CALLER_CALLABLES = [
  "argument",
  "argument-count",
  "apply-arguments",
  "arguments",
  "vector-of",
  "bind",
  "bound",
  "argument-list",
] as const satisfies readonly (keyof typeof FIXED)[];
export type BuiltinCallerCallable = (typeof BUILTIN_CALLER_CALLABLES)[number];
/** The Wasm parameters and results of the caller callable `kind`. */
export function builtinCallerCallableSignature(kind: BuiltinCallerCallable) {
  const { params, results }: { readonly params: readonly ValueType[]; readonly results: readonly ValueType[] } =
    FIXED[kind];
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
  const { params, results } =
    kind === "method"
      ? { params: Array.from({ length: closureMethodArity(symbol)! + 2 }, () => EXTERNAL), results: [EXTERNAL] }
      : kind === "publish-extras"
        ? {
            params: [scalar("i32"), ...Array.from({ length: publishExtrasArity(symbol)! }, () => EXTERNAL)],
            results: [],
          }
        : FIXED[kind];
  return Object.freeze({
    feature: `js.closure.${kind}` as const,
    ref: irIntrinsicFuncRef(symbol),
    params: Object.freeze([...params]),
    results: Object.freeze([...results]),
  });
}
