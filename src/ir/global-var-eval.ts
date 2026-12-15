// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import { annexBBlockFunctions } from "../shared/annexb-block-functions.js";
import { isProvidedGlobalName } from "../shared/contracts/provided-global-name.js";
import { identifierWritesOf, skipOuterExpressions } from "../shared/binding-writes.js";
import { evalBodyHasUseStrictDirective } from "../shared/use-strict-directive.js";
import { resolvesBelowScript } from "./analysis/ast-scope.js";
import { mayWriteGlobalKey } from "./builtin-global-binding.js";
import { mayObserveUnmodelledEvalRealm } from "./lexical-block-eval.js";
import { OBJECT_PROTOTYPE_KEYS, REALM_GLOBAL_NAMES } from "./program/builtin-prototype-keys.js";
/** EvalDeclarationInstantiation creates these bindings before the first statement. Annex B writes the function only on reaching its declaration. */
export function publishingEvalNames(source: ts.SourceFile): ReadonlySet<string> | undefined {
  const blocks = annexBBlockFunctions(source);
  if (blocks.some((fn) => !fn.writesVar)) return;
  const declarations = [...source.statements.filter(ts.isFunctionDeclaration), ...blocks.map((fn) => fn.declaration)];
  const allowed = new Set<ts.Node>(declarations);
  const names = new Set<string>();
  for (const fn of declarations) {
    if (
      !fn.name ||
      !fn.body ||
      fn.asteriskToken ||
      ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async ||
      evalBodyHasUseStrictDirective(fn.body.statements)
    )
      return;
    names.add(fn.name.text);
  }
  // (#7980) Stores are judged once the names are known (`hasConflictingEvalVarUse`); a catch binds its own parameter.
  const unsupported = (n: ts.Node): true | undefined => {
    if (
      (ts.isFunctionLike(n) && !allowed.has(n)) ||
      ts.isClassLike(n) ||
      ts.isWithStatement(n) ||
      (ts.isIdentifier(n) && n.text === "eval")
    )
      return true;
    if (ts.isVariableDeclaration(n) && !ts.isCatchClause(n.parent)) {
      if (
        !ts.isIdentifier(n.name) ||
        !ts.isVariableDeclarationList(n.parent) ||
        n.parent.flags & ts.NodeFlags.BlockScoped ||
        !ts.isVariableStatement(n.parent.parent) ||
        ts.findAncestor(n, ts.isFunctionLike) ||
        catchParameterNamed(n, n.name.text)
      )
        return true;
      names.add(n.name.text);
    }
    return ts.forEachChild(n, unsupported);
  };
  if (
    unsupported(source) ||
    !names.size ||
    [...names].some(
      (n) =>
        isProvidedGlobalName(n) ||
        REALM_GLOBAL_NAMES.has(n) ||
        OBJECT_PROTOTYPE_KEYS.has(n) ||
        Object.hasOwn(Object.prototype, n),
    )
  )
    return;
  return names;
}

/** A catch around `node` whose simple parameter is `name`: a `var` of that name there initializes the parameter (B.3.5). */
function catchParameterNamed(node: ts.Node, name: string): boolean {
  return !!ts.findAncestor(node.parent, (scope) => {
    const parameter = ts.isCatchClause(scope) ? scope.variableDeclaration?.name : undefined;
    return !!parameter && ts.isIdentifier(parameter) && parameter.text === name;
  });
}

/** Only names private to the proven eval sites can use the keyed fresh-realm representation. */
function hasConflictingEvalVarUse(
  files: readonly ts.SourceFile[],
  owners: ReadonlySet<ts.SourceFile>,
  names: ReadonlySet<string>,
): boolean {
  return files.some((file) => {
    const published = owners.has(file);
    const visit = (node: ts.Node): true | undefined => {
      if (
        !published &&
        (ts.isVariableDeclaration(node) ||
          ts.isParameter(node) ||
          ts.isFunctionDeclaration(node) ||
          ts.isBindingElement(node) ||
          ts.isClassLike(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        names.has(node.name.text)
      )
        return true;
      if (ts.isDeleteExpression(node)) {
        const operand = skipOuterExpressions(node.expression);
        if (ts.isIdentifier(operand) && names.has(operand.text)) return true;
      }
      if (
        !(published && ts.isVariableDeclaration(node)) &&
        identifierWritesOf(node).some((write) => names.has(write.target.text) && !resolvesBelowScript(write.target))
      )
        return true;
      return ts.forEachChild(node, visit);
    };
    return !!visit(file);
  });
}

/** The global object is initially extensible. Prove the program cannot change that or introduce an accessor, inherited binding, or enclosing lexical conflict. */
export function hasUnmodelledPublishingEval(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  evalSources: ReadonlyMap<ts.SourceFile, ReadonlySet<string>>,
  scriptNames: ReadonlySet<string> | undefined,
  closedSites: ReadonlySet<ts.Node>,
  foldsBuiltinMember: ((id: ts.Identifier) => boolean) | undefined,
): boolean {
  const names = new Set([...evalSources.values()].flatMap((values) => [...values]));
  const owners = new Set(evalSources.keys());
  const permitsDescriptorRead = (call: ts.CallExpression) => {
    const member = call.expression,
      key = call.arguments[1];
    return (
      call.arguments.length === 2 &&
      !!key &&
      ts.isStringLiteralLike(key) &&
      names.has(key.text) &&
      ts.isPropertyAccessExpression(member) &&
      member.name.text === "getOwnPropertyDescriptor" &&
      ts.isIdentifier(member.expression) &&
      member.expression.text === "Object" &&
      foldsBuiltinMember?.(member.expression) === true
    );
  };
  return (
    hasConflictingEvalVarUse(sources, owners, names) ||
    mayObserveUnmodelledEvalRealm(
      sources,
      owners,
      new Set([...names, ...(scriptNames ?? [])]),
      permitsDescriptorRead,
    ) ||
    [...names, "__proto__"].some((name) => mayWriteGlobalKey(checker, sources, name, closedSites))
  );
}
