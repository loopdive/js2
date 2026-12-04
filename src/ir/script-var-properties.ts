// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { annexBWritesScriptBinding } from "../shared/annexb-block-functions.js";
import { isNonReferenceName, skipOuterExpressions } from "../shared/binding-writes.js";
import { isProvidedGlobalName } from "../shared/always-undefined-binding.js";
import { isModuleInitVarList } from "../shared/var-declaration-lists.js";
import { ts } from "../ts-api.js";
import { moduleInitBindings } from "./module-init-vars.js";
import { BUILTIN_RUNG_NAMES, REALM_GLOBAL_NAMES } from "./program/builtin-prototype-keys.js";
import { moduleDeclares } from "./select-planned-closure-operands.js";

/** Connect var declarations to their property on the one fresh Script realm. */
export function scriptVarProperties(
  checker: ts.TypeChecker,
  script: ts.SourceFile,
  sources: readonly ts.SourceFile[],
  isGlobalObject: (node: ts.Expression) => boolean,
  coercesArgument: (callee: ts.Expression) => boolean,
) {
  const declarations = new Set<ts.VariableDeclaration>();
  const names = new Set<string>();
  const implicit = new Set<string>();
  if (!script.isDeclarationFile) {
    const observed = new Set<string>();
    let dynamicScope = false;
    const keyOf = (expression: ts.Expression | undefined) => {
      const key = expression && skipOuterExpressions(expression);
      if (key && ts.isStringLiteralLike(key)) observed.add(key.text);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isWithStatement(node)) dynamicScope = true;
      if (
        (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        isGlobalObject(skipOuterExpressions(node.expression))
      ) {
        if (ts.isPropertyAccessExpression(node)) observed.add(node.name.text);
        else keyOf(node.argumentExpression);
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
        isGlobalObject(skipOuterExpressions(node.right))
      ) {
        keyOf(node.left);
      } else if (
        (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
        node.arguments?.length &&
        isGlobalObject(skipOuterExpressions(node.arguments[0]!)) &&
        coercesArgument(skipOuterExpressions(node.expression))
      ) {
        // OrdinaryToPrimitive reads both methods from the live receiver.
        for (const name of BUILTIN_RUNG_NAMES.conversions) {
          observed.add(name);
          implicit.add(name);
        }
      } else if (
        ts.isCallExpression(node) &&
        node.arguments.length >= 2 &&
        isGlobalObject(skipOuterExpressions(node.arguments[0]!))
      ) {
        const callee = skipOuterExpressions(node.expression);
        if (
          ts.isPropertyAccessExpression(callee) &&
          (callee.name.text === "getOwnPropertyDescriptor" ||
            callee.name.text === "defineProperty" ||
            callee.name.text === "hasOwn")
        )
          keyOf(node.arguments[1]);
      }
      ts.forEachChild(node, visit);
    };
    for (const source of sources)
      if (source.text.includes("this") || source.text.includes("globalThis") || source.text.includes("\\"))
        visit(source);
    const unavailable = new Set<string>();
    for (const statement of script.statements) {
      for (const entry of moduleInitBindings(statement, "with-for-in-heads")) {
        if (!("name" in entry)) continue;
        const { name, declaration } = entry;
        if (dynamicScope || !observed.has(name.text)) continue;
        if (
          isProvidedGlobalName(name.text) ||
          REALM_GLOBAL_NAMES.has(name.text) ||
          name.text === "globalThis" ||
          !ts.isVariableDeclaration(declaration) ||
          !isModuleInitVarList(declaration.parent, "with-for-in-heads") ||
          !ts.isVariableStatement(declaration.parent.parent) ||
          declaration.parent.parent.parent !== script ||
          declaration.type ||
          moduleDeclares(script, name.text, true) ||
          annexBWritesScriptBinding(script, name.text)
        ) {
          unavailable.add(name.text);
          continue;
        }
        const symbol = checker.getSymbolAtLocation(name);
        if (!symbol?.declarations?.includes(declaration)) {
          unavailable.add(name.text);
          continue;
        }
        declarations.add(declaration);
        names.add(name.text);
      }
    }
    for (const name of unavailable) names.delete(name);
    for (const declaration of declarations)
      if (!names.has((declaration.name as ts.Identifier).text)) declarations.delete(declaration);
  }
  return {
    source: script,
    names,
    owns: (declaration: ts.Node) => ts.isVariableDeclaration(declaration) && declarations.has(declaration),
    resolves: (node: ts.Identifier) => {
      if (!names.has(node.text) || isNonReferenceName(node)) return false;
      const symbol = checker.getSymbolAtLocation(node);
      const resolved = symbol?.declarations;
      if (!resolved?.length) return false;
      // The checker can prefer a declaration-file global over a real Script var.
      // An intervening source binding still keeps its own scope.
      return (
        resolved.some((declaration) => ts.isVariableDeclaration(declaration) && declarations.has(declaration)) ||
        (implicit.has(node.text) && resolved.every((declaration) => declaration.getSourceFile().isDeclarationFile))
      );
    },
  };
}
