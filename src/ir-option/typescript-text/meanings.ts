// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9854) What names mean in a TypeScript file, without a question about types. */
import { aliasedSymbol, aliasedSymbolAt } from "../../shared/aliased-symbol.js";
import { ts } from "../../ts-api.js";

/** What a name, or a member that is read off a namespace or an `enum`, stands for. */
export type Meaning = (node: ts.Expression) => ts.Symbol | undefined;

export function meanings(checker: ts.TypeChecker): Meaning {
  /** What a module exports by `export * from`. */
  const passedOn = (owner: ts.Symbol): readonly ts.Symbol[] =>
    owner.exports?.has(ts.InternalSymbolName.ExportStar) ? checker.getExportsOfModule(owner) : [];
  const meaningOf: Meaning = (node) => {
    if (ts.isIdentifier(node)) return aliasedSymbolAt(checker, node);
    const key = memberKey(node);
    const owner = key && meaningOf(key.object);
    if (!owner) return undefined;
    const name = ts.escapeLeadingUnderscores(key.name);
    const member = owner.exports?.get(name) ?? passedOn(owner).find(({ escapedName }) => escapedName === name);
    return member && aliasedSymbol(checker, member);
  };
  return meaningOf;
}

/** The object and the name that the source writes in a member access. */
function memberKey(node: ts.Expression): { readonly object: ts.Expression; readonly name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { object: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
    return { object: node.expression, name: node.argumentExpression.text };
  return undefined;
}
