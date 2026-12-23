// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { BlockPublication } from "./block-publication.js";
import { ts } from "../../ts-api.js";
import { annexBBlockFunctions } from "../../shared/annexb-block-functions.js";
import { isProvidedGlobalName } from "../../shared/contracts/provided-global-name.js";
import { identifierWritesOf, skipOuterExpressions } from "../../shared/binding-writes.js";
import { evalBodyHasUseStrictDirective } from "../../shared/use-strict-directive.js";
import { catchParameterIsRedeclared } from "../../shared/var-declaration-lists.js";
import { resolvesBelowScript } from "../analysis/ast-scope.js";
import { mayWriteGlobalKey } from "../realm/builtin-global-binding.js";
import { mayObserveUnmodelledEvalRealm, validBlockBindings } from "./lexical-block-eval.js";
import { OBJECT_PROTOTYPE_KEYS, REALM_GLOBAL_NAMES } from "../program/builtin-prototype-keys.js";
import type { scriptVarProperties } from "../realm/script-var-properties.js";

/** The script vars whose binding is their global property (`scriptVarProperties`). */
type ScriptVarBindings = Pick<ReturnType<typeof scriptVarProperties>, "names" | "owns" | "resolves">;

/** EvalDeclarationInstantiation creates these bindings before the first statement. Annex B writes the function only on reaching its declaration. */
export function publishingEvalNames(source: ts.SourceFile): ReadonlySet<string> | undefined {
  const blocks = annexBBlockFunctions(source);
  const mixed = blocks.some((fn) => !fn.writesVar);
  if (mixed && (!blocks.some((fn) => fn.writesVar) || !validBlockBindings(source, false, true))) return;
  const lexical = new Set<ts.FunctionDeclaration>(blocks.filter((fn) => !fn.writesVar).map((fn) => fn.declaration));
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
    if (!lexical.has(fn)) names.add(fn.name.text);
  }
  // Keep the lexical and published sets disjoint. Only eligible functions
  // participate in EvalDeclarationInstantiation and the global write proof.
  for (const fn of lexical) if (fn.name && names.has(fn.name.text)) return;
  // (#7980) Stores are judged once the names are known (`hasConflictingEvalVarUse`); a catch binds its own parameter.
  // A `var` that redeclares an enclosing catch parameter stays refused, with or without an initializer: in the body
  // it names the parameter (B.3.5), which the script var model does not model either (`isModuleInitVarList`).
  const unsupported = (n: ts.Node): true | undefined => {
    if (
      (ts.isFunctionLike(n) && !allowed.has(n)) ||
      ts.isClassLike(n) ||
      ts.isWithStatement(n) ||
      (ts.isIdentifier(n) && n.text === "eval")
    )
      return true;
    if (mixed && ts.isCatchClause(n)) return true;
    if (ts.isVariableDeclaration(n) && !ts.isCatchClause(n.parent)) {
      if (mixed && ts.isVariableDeclarationList(n.parent) && n.parent.flags & ts.NodeFlags.BlockScoped)
        return !ts.isIdentifier(n.name) || names.has(n.name.text) ? true : ts.forEachChild(n, unsupported);
      if (
        !ts.isIdentifier(n.name) ||
        !ts.isVariableDeclarationList(n.parent) ||
        n.parent.flags & ts.NodeFlags.BlockScoped ||
        !ts.isVariableStatement(n.parent.parent) ||
        ts.findAncestor(n, ts.isFunctionLike) ||
        ts.findAncestor(n.parent, (c) => ts.isCatchClause(c) && catchParameterIsRedeclared(c, [n]))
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

/**
 * Only names private to the proven eval sites can use the keyed fresh-realm representation. (#8042) A script var
 * whose binding is its global property shares it: the eval's CreateGlobalVarBinding then finds it and keeps it. An
 * eval function of that name would redefine the non-configurable property, which the eval's lowering does not model.
 */
function hasConflictingEvalVarUse(
  files: readonly ts.SourceFile[],
  owners: ReadonlySet<ts.SourceFile>,
  names: ReadonlySet<string>,
  scriptVars: ScriptVarBindings | undefined,
): boolean {
  const functionNames = new Set(
    [...owners].flatMap((file) => file.statements.filter(ts.isFunctionDeclaration).map((fn) => fn.name!.text)),
  );
  const sharesScriptVar = (name: ts.Identifier): boolean => {
    if (!scriptVars || functionNames.has(name.text)) return false;
    if (scriptVars.resolves(name)) return true;
    return (
      (ts.isVariableDeclaration(name.parent) || ts.isFunctionDeclaration(name.parent)) &&
      name.parent.name === name &&
      scriptVars.owns(name.parent)
    );
  };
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
        names.has(node.name.text) &&
        !sharesScriptVar(node.name)
      )
        return true;
      if (ts.isDeleteExpression(node)) {
        const operand = skipOuterExpressions(node.expression);
        if (ts.isIdentifier(operand) && names.has(operand.text)) return true;
      }
      if (
        !(published && ts.isVariableDeclaration(node)) &&
        identifierWritesOf(node).some(
          (write) =>
            names.has(write.target.text) && !resolvesBelowScript(write.target) && !sharesScriptVar(write.target),
        )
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
  scriptVars: ScriptVarBindings | undefined,
  closedSites: ReadonlySet<ts.Node>,
  foldsBuiltinMember: ((id: ts.Identifier) => boolean) | undefined,
  proof?: BlockPublication,
): boolean {
  const names = new Set([...evalSources.values()].flatMap((values) => [...values]));
  const owners = new Set(evalSources.keys());
  if (hasConflictingEvalVarUse(sources, owners, names, scriptVars)) return true;
  const publication = proof && owners.size === 1 && owners.has(proof.body) ? proof : undefined;
  const permitsRealmAccess = (call: ts.CallExpression) => {
    if (call === publication?.definition) return true;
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
    mayObserveUnmodelledEvalRealm(
      sources,
      owners,
      new Set([...names, ...(scriptVars?.names ?? [])]),
      permitsRealmAccess,
      publication?.privateLiterals,
    ) ||
    (!publication && [...names, "__proto__"].some((name) => mayWriteGlobalKey(checker, sources, name, closedSites)))
  );
}
