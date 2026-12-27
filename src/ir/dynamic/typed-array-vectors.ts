// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10098) Which typed arrays can become vectors: those of a group (`typed-array-flow.ts`) that every read finds. The
 * others are left to the object flow, whose structs may be missing.
 */
import { ts } from "../../ts-api.js";
import { checkerOracleOf, type TypeOracle } from "../../checker/oracle.js";
import { callsInSight } from "../functions/calls-in-sight.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import { typedArraysOfCalls } from "../functions/proven-types.js";
import { isInitializedInModule } from "../modules/module-binding-script-var.js";
import { pristineBuiltinGlobal } from "../realm/builtin-global-binding.js";
import { type ModuleNumberBuffers, moduleNumberBuffers } from "./module-number-buffers.js";

export function typedArrayVectors(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
): (allocation: ts.NewExpression) => boolean {
  const { groupOf, valuesOf } = typedArraysOfCalls(checker, sources, callsInSight(checker, sources, entry));
  const oracle = checkerOracleOf(checker);
  const bufferIn = moduleNumberBuffers({
    oracle,
    isPristineGlobal: pristineBuiltinGlobal(checker, sources),
    isInitializedInModule: (variable) => isInitializedInModule(variable, checker),
  });
  return (allocation) => {
    const group = groupOf(allocation);
    return group !== undefined && valuesOf(group).every(isThereInTime(oracle, bufferIn));
  };
}

/** Whether the array that `value` names is there: a module's buffer always is. */
export const isThereInTime =
  (oracle: TypeOracle, bufferIn: ModuleNumberBuffers) =>
  (value: ts.Expression): boolean => {
    const variable = oracle.variableDeclarationOf(value);
    if (variable && bufferIn(variable)) return true;
    const declaration = ts.isIdentifier(value) ? oracle.valueDeclarationOf(value) : undefined;
    return !declaration || isInitializedFor(value, declaration);
  };

/** (#9091) The declaration ran before `use` does, in the same call: a closure or an earlier use may come first. */
function isInitializedFor(use: ts.Expression, declaration: ts.Declaration): boolean {
  if (enclosingFunction(declaration) !== enclosingFunction(use)) return false;
  if (ts.isParameter(declaration)) return true;
  const block = ts.findAncestor(declaration, ts.isVariableStatement)?.parent;
  return use.pos >= declaration.end && !(block && ts.isCaseOrDefaultClause(block));
}
