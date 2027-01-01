// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Queries answered by Node's module metadata and validators, with no runtime file loader. */
import { ts } from "../../../src/ts-api.ts";
import { memberName, isComputedCall } from "../../../src/node/commonjs/cjs-wrapper-names.ts";
import { unwrittenBindingOf } from "../../../src/ir/analysis/ast-scope.ts";
import { pathsArgument, requestValues, type RequestContext } from "../../../src/node/commonjs/cjs-request-values.ts";

interface Query {
  names?: readonly string[];
}

function isAccess(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

export function loaderQuery(access: ts.Node, context: RequestContext): Query | undefined {
  if (!isAccess(access) || memberName(access) !== "resolve" || ts.isOptionalChain(access)) return;
  const next = access.parent;
  if (isAccess(next) && next.expression === access && memberName(next) === "paths") return {};
  if (!isComputedCall(access)) return;
  const call = access.parent;
  const [id, options] = call.arguments;
  if (!id || call.arguments.length > 2 || ts.isSpreadElement(id)) return;
  if (!options) {
    // A computed parameter is checked by the real Node validator. An unlinked
    // string still records a library gap, even if the program catches it.
    const binding = ts.isIdentifier(id) && unwrittenBindingOf(id);
    return binding && ts.isParameter(binding) ? {} : undefined;
  }
  if (!ts.isObjectLiteralExpression(options)) return;
  const names = requestValues(id, context);
  if (!names) return;
  if (!options.properties.length) return { names };
  const value = pathsArgument(options);
  if (!value) return;
  if (
    ts.isStringLiteralLike(value) ||
    ts.isNumericLiteral(value) ||
    value.kind === ts.SyntaxKind.NullKeyword ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword
  )
    return {};
}
