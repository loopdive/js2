// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isAmbientDeclaration } from "../../shared/ambient-declarations.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import { collectPatternBindingNames, lexicalNamesOf } from "../analysis/ast-scope.js";

/**
 * EvalDeclarationInstantiation (§19.2.1.3 steps 3.a and 3.d): a `var` or a function declaration of a sloppy text may
 * not pass a lexical binding of its name on the way to the variable environment it is created in. A catch parameter
 * does not count (B.3.4). Annex B block functions only lose their `var`, so `varNames` leaves them out. PerformEval
 * throws before it creates a binding.
 */
export function collidesWithCallerLexical(
  call: ts.CallExpression,
  direct: boolean,
  varNames: ReadonlySet<string>,
): boolean {
  const declares = (names: Iterable<string>) => [...names].some((name) => varNames.has(name));
  let child: ts.Node = call;
  for (let scope = child.parent; direct && !ts.isSourceFile(scope); child = scope, scope = scope.parent) {
    if (isFunctionScopeBoundary(scope)) {
      const { parameters } = scope as ts.SignatureDeclaration;
      if (parameters?.some((parameter) => parameter === child))
        return (
          (!ts.isArrowFunction(scope) && varNames.has("arguments")) ||
          parameters.some(({ name }) => declares(collectPatternBindingNames(name)))
        );
      // A computed key of a method runs outside of it.
      if ((scope as ts.FunctionLikeDeclaration).body !== child) continue;
      // A top-level function of the body is a `var` name, any other declaration there a lexical one.
      return ts.isBlock(child) && declares(lexicalNamesOf(child, (node) => !ts.isFunctionDeclaration(node)));
    }
    const isBody = isFunctionScopeBoundary(scope.parent) && (scope.parent as ts.FunctionLikeDeclaration).body === scope;
    if (!isBody && !ts.isCatchClause(scope) && declares(lexicalNamesOf(scope))) return true;
  }
  const file = call.getSourceFile();
  return (
    !ts.isExternalModule(file) &&
    scriptGlobalLexicalNames(file).some((name) => !isAmbientDeclaration(name) && varNames.has(name.text))
  );
}
