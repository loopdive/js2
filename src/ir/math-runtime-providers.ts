// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { CodegenContext } from "../codegen/context/types.js";
import { definedFuncAt } from "../codegen/func-space.js";
import { emitInlineMathFunctions, lowerMathLibraryFunction } from "../codegen/math-helpers.js";
import type { F64LeafCallable } from "./f64-leaf-callables.js";
import type { PreparedIrRuntimeManifest } from "./intrinsic-support.js";
import type { IrLowerResolver } from "./lower.js";
import { IrInvariantError } from "./outcomes.js";

/**
 * The body of a pure f64 leaf in a module that reserved its callees: `calleeHandle` answers the function of a
 * callee by name. A leaf reaches nothing else, so every other reference is an invariant failure.
 */
export function f64LeafBody(
  { ref, body }: F64LeafCallable,
  calleeHandle: (name: string) => number,
  internFuncType: IrLowerResolver["internFuncType"],
): ReturnType<typeof lowerMathLibraryFunction> {
  if (typeof body === "function") return body();
  if (!("source" in body)) return body.build();
  const foreign = (what: string) => (): never => {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      `f64 leaf ${ref.name} references a ${what}`,
    );
  };
  return lowerMathLibraryFunction(body, {
    resolveFunc: (ref) => calleeHandle(ref.name),
    resolveGlobal: foreign("global"),
    resolveType: foreign("type"),
    internFuncType,
  });
}

/** Resolve an exact already-materialized self-host Math provider definition. */
export function preparedMathProviderIndex(ctx: CodegenContext, symbol: string): number | undefined {
  const index = ctx.funcMap.get(symbol);
  if (index === undefined || index < ctx.numImportFuncs) return undefined;
  return definedFuncAt(ctx, index)?.name === symbol ? index : undefined;
}

/** Materialize only the self-host Math providers selected by a frozen manifest. */
export function materializePreparedMathProviders(ctx: CodegenContext, prepared: PreparedIrRuntimeManifest): void {
  const selfHosted = prepared.manifest.providers.flatMap((provider) =>
    provider.implementation.kind === "self-hosted" ? [{ id: provider.id, symbol: provider.implementation.symbol }] : [],
  );
  if (selfHosted.some((provider) => preparedMathProviderIndex(ctx, provider.symbol) === undefined)) {
    // (#3526 F1-S1) The manifest now also carries non-Math intrinsic uses, so
    // this projection filters by the `math.` prefix instead of slicing every
    // use — `"js.number.box".slice(5)` would otherwise reach the Math emitter
    // as the method name `"mber.box"`.
    const methods = new Set(
      prepared.manifest.intrinsicUses.flatMap((use) =>
        use.id.startsWith("math.") ? [use.id.slice("math.".length)] : [],
      ),
    );
    emitInlineMathFunctions(ctx, methods);
  }
  for (const provider of selfHosted) {
    if (preparedMathProviderIndex(ctx, provider.symbol) === undefined) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "resolve",
        `runtime manifest provider ${provider.id} did not materialize ${provider.symbol}`,
      );
    }
  }
}
