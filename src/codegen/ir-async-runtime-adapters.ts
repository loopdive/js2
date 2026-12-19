// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { assertPreparedIrAsyncRuntimeCurrent } from "../ir/async-plan.js";
import type { IrFunction } from "../ir/nodes.js";
import { RUNTIME_BACKEND_REQUIREMENTS, type RuntimeBackendRequirement } from "../ir/runtime-manifest.js";
import type { CodegenContext } from "./context/types.js";
import { canonicalUndefinedExternInstrs } from "./any-helpers.js";
import { ensureAsyncDriveRuntime } from "./async-scheduler.js";
import { prepareNativePromiseNumberBoundary } from "./native-promise-number-boundary.js";

const preparedAsyncDrivePromiseTypeIdxByContext = new WeakMap<CodegenContext, number>();

/** Lookup-only frame type reservation populated by the pre-allocation census consumer. */
export function getPreparedAsyncDrivePromiseTypeIdx(ctx: CodegenContext): number {
  const promiseTypeIdx = preparedAsyncDrivePromiseTypeIdxByContext.get(ctx);
  if (promiseTypeIdx === undefined) {
    throw new Error("IR async native drive runtime was not reserved before frame lowering");
  }
  return promiseTypeIdx;
}

function collectPreparedAsyncBackendRequirements(
  ctx: CodegenContext,
  functions: readonly IrFunction[],
): readonly RuntimeBackendRequirement[] {
  const requirements = new Set<RuntimeBackendRequirement>();
  for (const fn of functions) {
    // (#7014) An `async` function with neither a plan nor a runtime is not a
    // PREPARED async owner: it keeps the direct async lowering and requests no
    // prepared host adapter. This census used to run only when the module froze
    // a runtime manifest for some other reason; since #5482 (3bcad2e9b2) any
    // string literal freezes one, so the await-free
    // `async function inner(): Promise<string> { return "x"; }` beside a literal
    // hard-failed the compile with "has no valid async plan owner". A HALF
    // attachment (plan without runtime, or a plan on a non-async body) is still
    // the invariant below.
    if (!fn.asyncPlan && !fn.asyncRuntime) continue;
    if (!fn.asyncPlan || !fn.asyncRuntime || fn.funcKind !== "async") {
      throw new Error(`IR async runtime attachment for ${fn.name} has no valid async plan owner`);
    }
    const runtime = assertPreparedIrAsyncRuntimeCurrent(fn.unitId, fn.name, fn.asyncPlan, fn.asyncRuntime);
    if (runtime.kind !== "standalone-native-wasmgc") {
      throw new Error(`IR async function ${fn.name} selected a host runtime on the wrong target`);
    }
    if (ctx.wasi || !ctx.nativeStrings || ctx.targetProfile.environment !== "none") {
      throw new Error(`IR async function ${fn.name} selected a native standalone runtime on the wrong target`);
    }
    for (const requirement of runtime.backendRequirements) requirements.add(requirement);
  }
  return RUNTIME_BACKEND_REQUIREMENTS.filter((requirement) => requirements.has(requirement));
}

/**
 * Materialize the native runtime pieces the prepared async functions require,
 * after semantic runtime-manifest freeze and before prepared component /
 * Program ABI sealing.
 */
export function materializePreparedAsyncRuntime(ctx: CodegenContext, functions: readonly IrFunction[]): void {
  for (const requirement of collectPreparedAsyncBackendRequirements(ctx, functions)) {
    if (requirement === "async.native.drive") {
      if (!preparedAsyncDrivePromiseTypeIdxByContext.has(ctx)) {
        const runtime = ensureAsyncDriveRuntime(ctx);
        preparedAsyncDrivePromiseTypeIdxByContext.set(ctx, runtime.promiseTypeIdx);
      }
    } else if (requirement === "async.native.number-boundary") prepareNativePromiseNumberBoundary(ctx);
    else canonicalUndefinedExternInstrs(ctx);
  }
}
