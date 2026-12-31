// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10098) Which reads of a typed array a vector can answer: it has no way to be missing, and no variable outside a call. */
import { ts } from "../../ts-api.js";
import type { TypeOracle } from "../../checker/oracle.js";
import { suspends } from "../analysis/loop-counter.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import type { ModuleNumberBuffers } from "./module-number-buffers.js";

export const vectorReads =
  (oracle: TypeOracle, bufferIn: ModuleNumberBuffers) =>
  (value: ts.Expression): boolean => {
    const fn = enclosingFunction(value);
    if (fn && !ts.isClassStaticBlockDeclaration(fn) && suspends(fn)) return false;
    const variable = oracle.variableDeclarationOf(value);
    if (variable && bufferIn(variable)) return true;
    const declaration = ts.isIdentifier(value) ? oracle.valueDeclarationOf(value) : undefined;
    return (
      !declaration || (fn !== undefined && enclosingFunction(declaration) === fn && runsBefore(declaration, value))
    );
  };

/** (#9091) In the same call the declaration ran before `use` does. */
function runsBefore(declaration: ts.Declaration, use: ts.Expression): boolean {
  if (ts.isParameter(declaration)) return true;
  const block = ts.findAncestor(declaration, ts.isVariableStatement)?.parent;
  return use.pos >= declaration.end && !(block && ts.isCaseOrDefaultClause(block));
}
