// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irCallableBindingKey } from "../core/callable-bindings.js";
import { functionContents } from "../analysis/function-contents.js";
import { assertPreparedIrProgramPopulation } from "./population.js";
import { preparedIrDataMismatch } from "./data.js";
import { programRuntimeCallables } from "./formatter-support.js";
import { locatedFailure } from "./owner.js";
import { PreparedIrProgramInvariantError } from "./errors.js";
import type { PreparedIrProgramFailure, PreparedIrProgramProducerInput } from "./prepared-contracts.js";
import { irRuntimeCallableDeclaration, type IrRuntimeCallableDeclaration } from "../runtime/callable-declarations.js";
import { collectNativeAsyncCallableDemands, IrNativeAsyncCallableError } from "../runtime/native-async-callables.js";
import { collectVectorCallableDemands, IrVectorCallableError } from "../runtime/vector-callables.js";
import { forEachBodyInstruction } from "../core/node-questions.js";

type RuntimeCallableInput = Pick<PreparedIrProgramProducerInput, "inventory" | "ir" | "derivedUnits">;

export { preparedIrRuntimeAbiAnchor, preparedIrRuntimeCallableBindingId } from "./runtime-abi-identity.js";

/** Caller-supplied declaration data cannot replace the canonical runtime catalog. */
export function assertPreparedIrRuntimeCallableDeclaration(declaration: IrRuntimeCallableDeclaration): void {
  const canonical = irRuntimeCallableDeclaration(declaration.ref);
  if (!canonical || preparedIrDataMismatch(canonical, declaration) !== undefined)
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      `runtime callable ${irCallableBindingKey(declaration.ref.binding)} contradicts its canonical declaration`,
    );
}

/** Ephemeral demand projection over the complete population; accepted bindings stay in the one ABI vector. */
export function prepareIrProgramRuntimeCallables(
  input: RuntimeCallableInput,
):
  | { readonly kind: "prepared"; readonly declarations: readonly IrRuntimeCallableDeclaration[] }
  | PreparedIrProgramFailure {
  assertPreparedIrProgramPopulation(input);
  const declarations = new Map<string, IrRuntimeCallableDeclaration>();
  const callableOf = programRuntimeCallables(input.inventory);
  for (const fn of input.ir.functions) {
    try {
      collectNativeAsyncCallableDemands([fn]);
      collectVectorCallableDemands([fn]);
    } catch (error) {
      if (!(error instanceof IrNativeAsyncCallableError) && !(error instanceof IrVectorCallableError)) throw error;
      return locatedFailure(input, fn.unitId, {
        kind: "invariant",
        code: "verifier-failure",
        stage: "verify",
        detail: error.message,
      });
    }
    for (const { ref } of functionContents(fn).callables) {
      const declaration = callableOf(ref);
      if (declaration) declarations.set(irCallableBindingKey(declaration.ref.binding), declaration);
      // Other intrinsic families retain their existing independent admission paths.
      else if (ref.binding.kind === "runtime")
        return locatedFailure(input, fn.unitId, {
          kind: "invariant",
          code: "unknown-function-ref",
          stage: "resolve",
          detail: `runtime callable ${irCallableBindingKey(ref.binding)} has no canonical declaration`,
        });
    }
  }
  return Object.freeze({
    kind: "prepared",
    declarations: Object.freeze(
      [...declarations].sort(([left], [right]) => left.localeCompare(right)).map(([, value]) => value),
    ),
  });
}
