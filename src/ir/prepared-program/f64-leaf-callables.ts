// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The pure f64 leaf callables of a Prepared program: functions of f64 parameters and one f64 result that need no
// carrier and call only each other. A program reaches one through the canonical provider that names it by symbol:
// the remainder recipes behind `%`, and the Math library functions that agree with node.

import { irCallableBindingKey, irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { forEachInstrDeep, type IrFunction } from "../core/nodes.js";
import type { IrFuncRef } from "../core/value-references.js";
import type { RuntimeProviderDefinition } from "../runtime/contracts/manifest.js";
import { PURE_MATH_RUNTIME_PROVIDERS } from "../runtime/manifest.js";
import { NUMBER_REMAINDER_DECLARATIONS } from "../runtime/number-remainder-callables.js";
import {
  EXACT_MATH_LIBRARY,
  mathLibraryMember,
  withMathCallees,
  type MathLibraryFunction,
} from "../../stdlib/math/index.js";
import type { WasmFunction } from "../../wasm/model/module-records.js";
import { buildNumberRemainderBody } from "../../wasm/physical/number-remainder.js";

export interface F64LeafCallable {
  /**
   * The binding a body calls it by: the IR's own call target, or the one its intrinsic's provider attaches. Its
   * `name` is the symbol a provider selects the leaf by.
   */
  readonly ref: IrFuncRef;
  /** Number of f64 parameters; the result is one f64. */
  readonly arity: number;
  /** A library function, or the builder of a physical body that calls nothing. */
  readonly body: MathLibraryFunction | (() => Pick<WasmFunction, "locals" | "body">);
}

/** A member's provider attaches the member's intrinsic; a helper is only ever called by name. */
function libraryLeaf(fn: MathLibraryFunction): F64LeafCallable {
  const member = mathLibraryMember(fn);
  const symbol = member === undefined ? fn.name : `math.${member}`;
  return { ref: irIntrinsicFuncRef(symbol, fn.name), arity: fn.arity, body: fn };
}

/** Callees before callers. */
const F64_LEAF_CALLABLES: readonly F64LeafCallable[] = Object.freeze([
  ...NUMBER_REMAINDER_DECLARATIONS.map(({ ref, params, feature }): F64LeafCallable => {
    const earlyMagnitude = feature === "js.number.remainder.early-magnitude";
    return { ref, arity: params.length, body: () => buildNumberRemainderBody(earlyMagnitude) };
  }),
  ...EXACT_MATH_LIBRARY.map(libraryLeaf),
]);

/** The leaf a provider's symbol selects. */
export function f64LeafCallable(symbol: string): F64LeafCallable | undefined {
  return F64_LEAF_CALLABLES.find((leaf) => leaf.ref.name === symbol);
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

const MATH_WITHOUT_LEAF: ReadonlySet<string> = new Set(
  PURE_MATH_RUNTIME_PROVIDERS.filter(
    (provider) => provider.implementation.kind === "self-hosted" && f64LeafSymbol(provider) === undefined,
  ).map(({ feature }) => feature),
);

/** (#8696) `fn` calls a Math method that a WasmGC module has no body for: its library function is no leaf. */
export function callsMathWithoutLeaf(fn: IrFunction): boolean {
  let calls = false;
  for (const block of fn.blocks)
    for (const root of block.instrs)
      forEachInstrDeep(root, (instruction) => {
        calls ||= instruction.kind === "intrinsic" && MATH_WITHOUT_LEAF.has(instruction.id);
      });
  return calls;
}

/** The leaves the given provider symbols select, with everything those call, in list order. */
export function f64LeafClosure(symbols: ReadonlySet<string | undefined>): readonly F64LeafCallable[] {
  const selected = F64_LEAF_CALLABLES.filter((leaf) => symbols.has(leaf.ref.name));
  const called: ReadonlySet<unknown> = withMathCallees(
    selected.flatMap(({ body }) => (typeof body === "function" ? [] : [body])),
  );
  return F64_LEAF_CALLABLES.filter((leaf) => selected.includes(leaf) || called.has(leaf.body));
}
