// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The pure f64 leaf callables of a Prepared program: functions of f64 parameters and one f64 result that need no
// carrier and call only each other. A program reaches one through the canonical provider that names it by symbol:
// the remainder recipes behind `%`, and the Math library functions that agree with node.

import { irCallableBindingKey, irIntrinsicFuncRef } from "./core/callable-bindings.js";
import { isIntrinsicId } from "./core/intrinsics.js";
import type { IrFuncRef } from "./core/value-references.js";
import type { RuntimeProviderDefinition } from "./runtime/contracts/manifest.js";
import {
  EXACT_MATH_LIBRARY,
  mathLibraryMember,
  withMathCallees,
  type MathLibraryFunction,
} from "../stdlib/math/index.js";
import { buildNumberRemainderBody } from "../wasm/physical/number-remainder.js";

export interface F64LeafCallable {
  /** The binding a body calls it by: the IR's own call target, or the one its intrinsic's provider attaches. */
  readonly ref: IrFuncRef;
  /** Name, arity, callees and body; the name is the symbol its provider selects it by. */
  readonly fn: MathLibraryFunction;
}

/** One of the two remainder recipes, under the symbol its `js.number.remainder*` provider and the IR's call name. */
const remainder = (symbol: string, earlyMagnitude: boolean): F64LeafCallable => ({
  ref: irIntrinsicFuncRef(symbol),
  fn: { name: symbol, arity: 2, callees: [], build: () => buildNumberRemainderBody(earlyMagnitude) },
});

/** A member's provider attaches the member's intrinsic; a helper is only ever called by name. */
function libraryLeaf(fn: MathLibraryFunction): F64LeafCallable {
  const intrinsic = `math.${mathLibraryMember(fn)}`;
  return { ref: irIntrinsicFuncRef(isIntrinsicId(intrinsic) ? intrinsic : fn.name, fn.name), fn };
}

/** Callees before callers. */
const F64_LEAF_CALLABLES: readonly F64LeafCallable[] = Object.freeze([
  remainder("__fmod", false),
  remainder("__fmod_early_magnitude", true),
  ...EXACT_MATH_LIBRARY.map(libraryLeaf),
]);

/** The leaf a provider's symbol selects. */
export function f64LeafCallable(symbol: string): F64LeafCallable | undefined {
  return F64_LEAF_CALLABLES.find((leaf) => leaf.fn.name === symbol);
}

/** Whether `ref` is the binding of a leaf. */
export function isF64LeafRef(ref: IrFuncRef): boolean {
  const key = irCallableBindingKey(ref.binding);
  return F64_LEAF_CALLABLES.some((leaf) => irCallableBindingKey(leaf.ref.binding) === key);
}

/** The symbol by which `provider` selects a leaf; undefined when it selects none. */
export function f64LeafSymbol({ implementation }: RuntimeProviderDefinition): string | undefined {
  return "symbol" in implementation && f64LeafCallable(implementation.symbol) ? implementation.symbol : undefined;
}

/** The leaves the given provider symbols select, with everything those call, in list order. */
export function f64LeafClosure(symbols: ReadonlySet<string | undefined>): readonly F64LeafCallable[] {
  const reached = withMathCallees(F64_LEAF_CALLABLES.flatMap((leaf) => (symbols.has(leaf.fn.name) ? [leaf.fn] : [])));
  return F64_LEAF_CALLABLES.filter((leaf) => reached.has(leaf.fn));
}
