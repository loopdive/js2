// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10098) Which typed arrays are meant to be vectors: those of a group (`typed-array-flow.ts`) all of whose reads a
 * vector can answer. The object flow makes structs of the others. One that `source-number-buffers.ts` refuses after all,
 * say for a key that is no number, stays a value of any kind.
 */
import type { ts } from "../../ts-api.js";
import { callsInSight } from "../functions/calls-in-sight.js";
import { keepsInitializer, typedArraysOfCalls } from "../functions/proven-types.js";
import type { TypedArrayFlow } from "../functions/typed-array-flow.js";
import { isInitializedInModule } from "../modules/module-binding-script-var.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import { pristineBuiltinGlobal } from "../realm/builtin-global-binding.js";
import { moduleNumberBuffers } from "./module-number-buffers.js";
import { vectorReads } from "./vector-reads.js";

export function typedArrayVectors(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
): (allocation: ts.NewExpression) => boolean {
  const oracle = checkerOracleOf(checker);
  const bufferIn = moduleNumberBuffers({
    ranges: { oracle, keepsInitializer: (variable) => keepsInitializer(variable, checker) },
    isPristineGlobal: pristineBuiltinGlobal(checker, sources),
    isInitializedInModule: (variable) => isInitializedInModule(variable, checker),
  });
  const isVectorRead = vectorReads(oracle, bufferIn);
  let flow: TypedArrayFlow | undefined;
  return (allocation) => {
    flow ??= typedArraysOfCalls(checker, sources, callsInSight(checker, sources, entry));
    const group = flow.groupOf(allocation);
    return group !== undefined && flow.valuesOf(group).every(isVectorRead);
  };
}
