// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { annexBWritesScriptBinding } from "../shared/annexb-block-functions.js";
import { isNonReferenceName, skipOuterExpressions } from "../shared/binding-writes.js";
import { isProvidedGlobalName } from "../shared/always-undefined-binding.js";
import { isModuleInitVarList } from "../shared/var-declaration-lists.js";
import { ts } from "../ts-api.js";
import { moduleInitBindings } from "./module-init-vars.js";
import { BUILTIN_RUNG_NAMES, OBJECT_PROTOTYPE_KEYS, REALM_GLOBAL_NAMES } from "./program/builtin-prototype-keys.js";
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
  // The conversion methods OrdinaryToPrimitive reads from the global object when a call coerces it.
  const conversions = new Set<string>();
  let implicit: ReadonlySet<string> = new Set();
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
          conversions.add(name);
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
    implicit = implicitScriptGlobals(checker, script);
  }
  const resolvesImplicit = (node: ts.Identifier) =>
    implicit.has(node.text) && !isNonReferenceName(node) && checker.getSymbolAtLocation(node) === undefined;
  return {
    source: script,
    names,
    owns: (declaration: ts.Node) => ts.isVariableDeclaration(declaration) && declarations.has(declaration),
    resolves: (node: ts.Identifier) => {
      if (resolvesImplicit(node)) return true;
      if (!names.has(node.text) || isNonReferenceName(node)) return false;
      const symbol = checker.getSymbolAtLocation(node);
      const resolved = symbol?.declarations;
      if (!resolved?.length) return false;
      // The checker can prefer a declaration-file global over a real Script var.
      // An intervening source binding still keeps its own scope.
      return (
        resolved.some((declaration) => ts.isVariableDeclaration(declaration) && declarations.has(declaration)) ||
        (conversions.has(node.text) && resolved.every((declaration) => declaration.getSourceFile().isDeclarationFile))
      );
    },
    /** The property exists only once a sloppy write created it: a read before that is a ReferenceError. */
    mayBeAbsent: resolvesImplicit,
    /** The names of `implicit` the startup of `file` hands the realm as keys only a write creates. */
    createdIn: (file: ts.SourceFile) => (file === script && implicit.size ? [...implicit].sort() : undefined),
  };
}

/**
 * (#7372 slice 3) The names an assignment writes as properties of the global object (§6.2.5.6 PutValue on an
 * unresolvable reference: sloppy code creates the property, strict code throws while it is absent): the checker binds
 * them to nothing, the realm serves no global of that name, and the global object's prototype chain cannot answer
 * them. A standard global the realm does not model (`escape`, `WeakRef`) is kept out by the first rule: the program's
 * lib declares it. None when the script spells `eval` (code the graph does not hold may declare one) or has a `with`
 * (an object may bind one).
 */
function implicitScriptGlobals(checker: ts.TypeChecker, script: ts.SourceFile): ReadonlySet<string> {
  const created = new Set<string>();
  const excluded = new Set<string>();
  let dynamicCode = false;
  const visit = (node: ts.Node): void => {
    if (ts.isWithStatement(node) || (ts.isIdentifier(node) && node.text === "eval")) dynamicCode = true;
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const target = skipOuterExpressions(node.left);
      if (ts.isIdentifier(target) && checker.getSymbolAtLocation(target) === undefined) {
        const name = target.text;
        if (
          isProvidedGlobalName(name) ||
          REALM_GLOBAL_NAMES.has(name) ||
          OBJECT_PROTOTYPE_KEYS.has(name) ||
          name === "arguments"
        )
          excluded.add(name);
        else if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) created.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(script);
  if (dynamicCode) return new Set();
  for (const name of excluded) created.delete(name);
  return created;
}
