// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../src/ts-api.js";

/**
 * (#9382) `checker` as it is without TypeScript's inference: what the source does not annotate, in the program's own
 * files, has the type `any`. Names, symbols, literals and the library's types stay, and so do the results of exported
 * functions, which the host's side of a call is made from. A test that mocks `src/checker/program-type-checker.ts` with
 * it shows which programs js2 types by itself.
 */
export function untypedChecker(checker: ts.TypeChecker): ts.TypeChecker {
  const any = checker.getAnyType();
  const isInferred = (node: (ts.Node & { readonly type?: ts.Node }) | undefined): boolean =>
    node !== undefined && !node.getSourceFile().isDeclarationFile && !node.type && !ts.isLiteralExpression(node);
  const isExported = (declaration: ts.SignatureDeclaration | ts.JSDocSignature): boolean =>
    ts.isFunctionDeclaration(declaration) && (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export) !== 0;
  const untyped: Partial<ts.TypeChecker> = {
    getTypeAtLocation: (node) =>
      isInferred(node) && isInferred(node.parent ?? node) ? any : checker.getTypeAtLocation(node),
    getTypeOfSymbolAtLocation: (symbol, node) =>
      isInferred(symbol.valueDeclaration) ? any : checker.getTypeOfSymbolAtLocation(symbol, node),
    getTypeOfSymbol: (symbol) => (isInferred(symbol.valueDeclaration) ? any : checker.getTypeOfSymbol(symbol)),
    getReturnTypeOfSignature: (signature) =>
      isInferred(signature.declaration) && !isExported(signature.declaration!)
        ? any
        : checker.getReturnTypeOfSignature(signature),
    getContextualType: (node) => (node.getSourceFile().isDeclarationFile ? checker.getContextualType(node) : undefined),
  };
  return { ...checker, ...untyped };
}
