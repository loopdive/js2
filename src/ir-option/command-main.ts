// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9157) The function a WASI command starts with once its modules have run. */
import type { MultiTypedAST } from "../checker/index.js";
import { isFunction } from "../ir/analysis/object-flow/source-index.js";
import { irFunctionBodyReturnsValue, returnedExpressions } from "../ir/functions/function-body-shape.js";
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import type { ExportTypes } from "../value-bridge-exports.js";

/** Whether all that the function returns are promises of `then` with a callback that returns nothing. */
function endsInNothing({ declaration }: ts.Signature): boolean {
  const returned = isFunction(declaration) ? returnedExpressions(declaration) : undefined;
  return returned !== undefined && returned.length > 0 && returned.every(isThenOfNothing);
}

function isThenOfNothing(expression: ts.Expression): boolean {
  const node = skipOuterExpressions(expression);
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const [callback, onFailure] = node.arguments;
  return (
    node.expression.name.text === "then" &&
    callback !== undefined &&
    onFailure === undefined &&
    (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) &&
    !callback.asteriskToken &&
    ts.isBlock(callback.body) &&
    !irFunctionBodyReturnsValue(callback.body)
  );
}

/** Whether the entry exports a function `main` that takes and answers nothing, at once or in a promise. */
export function startsWithMain({ entryFile, checker }: MultiTypedAST, exportTypes: ExportTypes): boolean {
  const module = checker.getSymbolAtLocation(entryFile);
  const main = module && checker.getExportsOfModule(module).find(({ name }) => name === "main");
  if (!main) return false;
  const { signatures, resultOf } = exportTypes(main);
  const answersNothing = (signature: ts.Signature): boolean =>
    ((checker.getAwaitedType(resultOf(signature))?.flags ?? 0) & ts.TypeFlags.VoidLike) !== 0 ||
    // The flow does not follow what such a promise holds.
    endsInNothing(signature);
  return (
    signatures.length > 0 &&
    signatures.every((signature) => signature.parameters.length === 0 && answersNothing(signature))
  );
}
