// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10009) What the flow finds of an export whose declaration does not show that it is a function, as `const f = make()`. */
import { FOUND_TYPES } from "../checker/own-types.js";
import type { Known, Type } from "../ir/analysis/object-flow/known.js";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { type Binding, type FunctionNode, isBinding, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { aliasedSymbol, aliasedSymbolAt } from "../shared/aliased-symbol.js";
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";

/** The functions of the program that a value is one of; undefined where it may be something else. */
export function onlyFunctions({ types, open }: Known): readonly FunctionNode[] | undefined {
  const held = [...types].map((type) => (typeof type === "string" ? undefined : type.origin.at));
  const isShown = (at: ts.Node | string | undefined): at is FunctionNode => typeof at === "object" && isFunction(at);
  return !open && held.length > 0 && held.every(isShown) ? held : undefined;
}

/** What an export holds that starts with more than a literal: a function, or what the flow finds. */
function heldBy(
  exported: ts.Symbol,
  checker: ts.TypeChecker,
  flow: () => KnownTypes | undefined,
): Known | FunctionNode | undefined {
  const declaration = aliasedSymbol(checker, exported)?.declarations?.[0];
  if (!declaration) return undefined;
  if (ts.isExportAssignment(declaration))
    return mayBeFunction(declaration.expression) ? flow()?.expression(declaration.expression) : undefined;
  if (!isBinding(declaration)) return undefined;
  const { initializer, name } = declaration;
  if (ts.isIdentifier(name) && initializer && !mayBeFunction(initializer)) return undefined;
  const known = flow();
  const value = known?.declared(declaration);
  // The flow follows no member of a namespace.
  const declarations = value?.open ? sourceOf(declaration, checker)?.declarations : undefined;
  const target = declarations?.find(isFunction) ?? declarations?.[0];
  if (isFunction(target)) return target;
  if (target && ts.isExportAssignment(target)) return known?.expression(target.expression);
  return target && isBinding(target) ? known?.declared(target) : value;
}

/** What a variable takes its value from by a name, as `B.mk` or, of a namespace, `const { mk } = B`. */
function sourceOf(declaration: Binding, checker: ts.TypeChecker): ts.Symbol | undefined {
  const named = (from: ts.Expression | undefined) => from && aliasedSymbolAt(checker, skipOuterExpressions(from));
  if (!ts.isBindingElement(declaration)) return named(declaration.initializer);
  const { parent, propertyName: key = declaration.name } = declaration;
  const holder = ts.isVariableDeclaration(parent.parent) ? named(parent.parent.initializer) : undefined;
  if (!holder || (holder.flags & ts.SymbolFlags.Module) === 0 || !ts.isIdentifier(key)) return undefined;
  const member = checker.getExportsOfModule(holder).find(({ name }) => name === key.text);
  return member && aliasedSymbol(checker, member);
}

/** The operators that answer an operand. */
const HANDS_ON: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.EqualsToken,
]);

/** By its syntax. The flow takes long, and most exported values that are no function are written as such. */
function mayBeFunction(expression: ts.Expression): boolean {
  const node = skipOuterExpressions(expression);
  if (ts.isBinaryExpression(node)) return HANDS_ON.has(node.operatorToken.kind);
  return (
    ts.isIdentifier(node) ||
    ts.isCallExpression(node) ||
    ts.isTaggedTemplateExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isConditionalExpression(node)
  );
}

/** A function, but no class. */
const isCallable = (type: Type): boolean =>
  typeof type === "string"
    ? type === "Function"
    : type.name === "Function" && !(typeof type.origin.at === "object" && ts.isClassLike(type.origin.at));

/** The signatures of an export that is a function: of those that the program shows, or one that says nothing. */
export function foundSignatures(
  exported: ts.Symbol,
  checker: ts.TypeChecker,
  flow: () => KnownTypes | undefined,
): readonly ts.Signature[] {
  const value = heldBy(exported, checker, flow);
  if (!value) return [];
  const signatures = (functions: readonly FunctionNode[]) =>
    functions.flatMap((fn) => checker.getSignatureFromDeclaration(fn) ?? []);
  if (!("types" in value)) return signatures([value]);
  const shown = onlyFunctions(value);
  if (shown) return signatures(shown);
  // An element may be missing.
  const types = [...value.types].filter((type) => type !== "undefined");
  return types.length > 0 && types.every(isCallable) ? FOUND_TYPES.function.getCallSignatures() : [];
}
