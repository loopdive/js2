// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9910) Which `enum` objects a program may change: an `enum` is an ordinary object, though its type is read-only. */
import { identifierValueSymbol, isDeleteOperand, isStoreTarget } from "../../shared/binding-writes.js";
import { aliasedSymbol } from "../../shared/aliased-symbol.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { outermostTransparent, skipTransparentExpressions } from "../../shared/transparent-expressions.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { Meaning } from "./meanings.js";

const { SymbolFlags } = ts;

/** Whether the program does more with the `enum` than read its members. */
export function changedEnums(
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  meaningOf: Meaning,
): (declaration: ts.EnumDeclaration) => boolean {
  /** The enums, namespaces and modules that go somewhere as objects, or in which something is stored. */
  const loose = new Set<ts.Symbol>();
  const follow = (name: ts.Identifier): void => {
    const named = identifierValueSymbol(checker, name);
    let symbol = named && aliasedSymbol(checker, named);
    for (let node: ts.Expression = name; symbol && holdsEnums(symbol); ) {
      const member = memberRead(node);
      if (!member) return void loose.add(symbol);
      const next = meaningOf(member);
      // A key that the source does not spell can name any enum of a namespace.
      if (!next && !isEnum(symbol)) return void loose.add(symbol);
      [node, symbol] = [member, next];
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isValueReference(node)) follow(node);
    forEachChild(node, visit);
  };
  sources.forEach(visit);
  const isAnyLoose = [...loose].some((symbol) => !isEnum(symbol));
  return ({ name }) => isAnyLoose || loose.has(checker.getSymbolAtLocation(name)!);
}

const isEnum = ({ flags }: ts.Symbol): boolean => (flags & SymbolFlags.Enum) !== 0;
const holdsEnums = ({ flags }: ts.Symbol): boolean => (flags & (SymbolFlags.Enum | SymbolFlags.ValueModule)) !== 0;

/** The member access that only reads from the object `node`. */
function memberRead(node: ts.Expression): ts.Expression | undefined {
  const { parent } = outermostTransparent(node);
  if (!ts.isPropertyAccessExpression(parent) && !ts.isElementAccessExpression(parent)) return undefined;
  if (skipTransparentExpressions(parent.expression) !== node) return undefined;
  const target = outermostTransparent(parent);
  return isStoreTarget(target) || isDeleteOperand(target) ? undefined : parent;
}
