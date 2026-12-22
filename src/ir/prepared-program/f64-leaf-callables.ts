// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The pure f64 leaf callables of a Prepared program: functions of f64 parameters and one f64 result that need no
// carrier and call only each other. The trig accessors among them address module storage
// (`src/wasm/physical/trig-storage.ts`). A program reaches a leaf through the canonical provider that names it by
// symbol: the remainder recipes behind `%`, and the Math library functions that agree with node.

import { irCallableBindingKey, irIntrinsicFuncRef } from "../core/callable-bindings.js";
import type { IrFuncRef } from "../core/value-references.js";
import type { RuntimeProviderDefinition } from "../runtime/contracts/manifest.js";
import { NUMBER_REMAINDER_DECLARATIONS } from "../runtime/number-remainder-callables.js";
import {
  EXACT_MATH_LIBRARY,
  mathLibraryMember,
  TRIG_STORAGE_CONTENTS,
  withMathCallees,
  type MathLibraryFunction,
} from "../../stdlib/math/index.js";
import type { WasmFunction } from "../../wasm/model/module-records.js";
import { buildNumberRemainderBody } from "../../wasm/physical/number-remainder.js";
import type { TrigGlobalContents } from "../../wasm/physical/trig-storage.js";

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

/** What the trig storage of a module holds that emits the leaves `symbols` name; undefined when none addresses it. */
export function f64LeafStorage(symbols: readonly string[]): TrigGlobalContents | undefined {
  const addressesStorage = (symbol: string): boolean => {
    const body = f64LeafCallable(symbol)?.body;
    return typeof body === "object" && "buildOver" in body;
  };
  return symbols.some(addressesStorage) ? TRIG_STORAGE_CONTENTS : undefined;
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
  const selected = F64_LEAF_CALLABLES.filter((leaf) => symbols.has(leaf.ref.name));
  const called: ReadonlySet<unknown> = withMathCallees(
    selected.flatMap(({ body }) => (typeof body === "function" ? [] : [body])),
  );
  return F64_LEAF_CALLABLES.filter((leaf) => selected.includes(leaf) || called.has(leaf.body));
}
