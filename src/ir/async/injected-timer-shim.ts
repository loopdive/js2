// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";

export interface IrInjectedTimerShimCertification {
  readonly declaration: ts.FunctionDeclaration & { readonly name: ts.Identifier; readonly body: ts.Block };
  readonly hostDeclaration: ts.FunctionDeclaration & { readonly name: ts.Identifier };
  readonly call: ts.CallExpression;
}

function symbolAt(node: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
  return checker.getSymbolAtLocation(node);
}

/** Prove the exact compiler-injected #1501 setTimeout wrapper. */
export function certifyExactInjectedTimerShim(
  declaration: ts.Declaration,
  checker: ts.TypeChecker,
): IrInjectedTimerShimCertification | undefined {
  if (
    !ts.isFunctionDeclaration(declaration) ||
    !declaration.name ||
    declaration.name.text !== "setTimeout" ||
    declaration.asteriskToken ||
    (declaration.typeParameters?.length ?? 0) !== 0 ||
    declaration.modifiers?.length ||
    declaration.parameters.length !== 2 ||
    !declaration.body ||
    declaration.body.statements.length !== 1 ||
    !ts.isIdentifier(declaration.parameters[0]!.name) ||
    !ts.isIdentifier(declaration.parameters[1]!.name) ||
    declaration.parameters.some(
      (parameter) =>
        parameter.questionToken || parameter.dotDotDotToken || parameter.initializer || parameter.modifiers?.length,
    )
  ) {
    return undefined;
  }
  const sourceFile = declaration.getSourceFile();
  if (!sourceFile.text.startsWith("// #1501 timer host-import shim (auto-injected)")) return undefined;
  const callbackType = declaration.parameters[0]!.type;
  const delayType = declaration.parameters[1]!.type;
  if (
    !callbackType ||
    !ts.isFunctionTypeNode(callbackType) ||
    callbackType.parameters.length !== 0 ||
    callbackType.type.kind !== ts.SyntaxKind.VoidKeyword ||
    (callbackType.typeParameters?.length ?? 0) !== 0 ||
    delayType?.kind !== ts.SyntaxKind.NumberKeyword ||
    declaration.type?.kind !== ts.SyntaxKind.NumberKeyword
  ) {
    return undefined;
  }
  const statement = declaration.body.statements[0]!;
  if (!ts.isReturnStatement(statement) || !statement.expression || !ts.isCallExpression(statement.expression)) {
    return undefined;
  }
  const call = statement.expression;
  if (
    call.questionDotToken ||
    (call.typeArguments?.length ?? 0) !== 0 ||
    !ts.isIdentifier(call.expression) ||
    call.expression.text !== "__timer_set_timeout" ||
    call.arguments.length !== 2 ||
    !ts.isIdentifier(call.arguments[0]!) ||
    !ts.isIdentifier(call.arguments[1]!)
  ) {
    return undefined;
  }
  const callbackSymbol = symbolAt(declaration.parameters[0]!.name, checker);
  const delaySymbol = symbolAt(declaration.parameters[1]!.name, checker);
  if (
    symbolAt(call.arguments[0]!, checker) !== callbackSymbol ||
    symbolAt(call.arguments[1]!, checker) !== delaySymbol
  ) {
    return undefined;
  }
  const hostSymbol = symbolAt(call.expression, checker);
  const hostDeclaration = hostSymbol?.valueDeclaration ?? hostSymbol?.declarations?.[0];
  if (
    !hostDeclaration ||
    !ts.isFunctionDeclaration(hostDeclaration) ||
    !hostDeclaration.name ||
    hostDeclaration.name.text !== "__timer_set_timeout" ||
    hostDeclaration.body ||
    hostDeclaration.getSourceFile() !== sourceFile ||
    hostDeclaration.parameters.length !== 2 ||
    hostDeclaration.parameters.some(
      (parameter) =>
        parameter.type?.kind !== ts.SyntaxKind.AnyKeyword ||
        parameter.questionToken ||
        parameter.dotDotDotToken ||
        parameter.initializer,
    ) ||
    hostDeclaration.type?.kind !== ts.SyntaxKind.AnyKeyword ||
    sourceFile.statements[0] !== hostDeclaration ||
    sourceFile.statements[1] !== declaration
  ) {
    return undefined;
  }
  return {
    declaration: declaration as typeof declaration & { readonly name: ts.Identifier; readonly body: ts.Block },
    hostDeclaration: hostDeclaration as typeof hostDeclaration & { readonly name: ts.Identifier },
    call,
  };
}

export function isExactInjectedTimerShim(declaration: ts.Declaration, checker: ts.TypeChecker): boolean {
  return certifyExactInjectedTimerShim(declaration, checker) !== undefined;
}
