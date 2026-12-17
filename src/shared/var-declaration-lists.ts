// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// `var`-kind declaration lists, and (#7106 S5, levers L and L2) the ones the
// synthetic module initializer models: the list of a `var` statement or of a
// `for (;;)` `var` head anywhere in a script's top-level code, directly or
// nested in its blocks, branches, loops, labels, `try` and `switch`. Their
// names are script `var`s, each in an exact persistent `__mod_<name>` slot that
// the prologue seeds, so they need no hoisting support: a nested declaration is
// a write at its position. Shared by the IR (selection, lowering, binding
// identity) and by legacy's module-global registration, which hands such a
// slot to the Program ABI. (#7377, #8115) The Prepared producer also models a
// script-level for-in or for-of head (`ScriptVarModel`).

import { ts } from "../ts-api.js";

/** A `var` list: not `let`, `const`, `using` or `await using`. */
export function isVarDeclarationList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using | ts.NodeFlags.AwaitUsing)) === 0;
}

/** A `let` or `const` list: neither a `var` list nor a resource (`using`, `await using`) list. */
export function isLetOrConstDeclarationList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0;
}

/**
 * (#7377) Which `var` lists a pipeline's module initializer models as script vars:
 *
 * - `"statement-and-for-heads"`: `var` statements and `for (;;)` heads (legacy, the ordinary selector and the
 *   ordinary integration);
 * - `"with-for-in-of-heads"`: also a `for (var k in o)` head with one identifier declaration and no initializer, and
 *   (#8115) any `for (var … of o)` head, a pattern's too (the Prepared producer, whose for-in and for-of lowerings
 *   write each step's value into those script vars).
 *
 * The model also names its pipeline where the two differ in what they own: (#7685) only the Prepared producer's IR
 * owns an ES module's storage, so only under its model do a module's nested lists bind module-init globals
 * (`isModuleInitGlobalDeclaration`).
 *
 * The two answer alike on every list of a script that is not a for-in or for-of head. No caller has a default: each names its model.
 */
export type ScriptVarModel = "statement-and-for-heads" | "with-for-in-of-heads";

// The Prepared source realm cannot supply symbols as keys yet. The intrinsic
// Array.prototype @@unscopables is the one built-in exception to a plain
// HasProperty lookup. Refuse names it could mask until that property is modeled.
const ARRAY_UNSCOPABLES = new Set([
  "at",
  "copyWithin",
  "entries",
  "fill",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "includes",
  "keys",
  "toReversed",
  "toSorted",
  "toSpliced",
  "values",
]);

/** Names for which a native object-environment lookup can use HasProperty alone. */
export function preparedWithBindingName(name: string): boolean {
  return !ARRAY_UNSCOPABLES.has(name);
}

/** TypeScript suppresses symbol-at-location in a with body. A var declaration still
 * belongs to its lexical variable environment, irrespective of where its write lands. */
export function withVarDeclarationSymbol(
  name: ts.Identifier,
  checker: ts.TypeChecker,
  model: ScriptVarModel | undefined,
): ts.Symbol | undefined {
  const d = name.parent;
  if (
    model !== "with-for-in-of-heads" ||
    !ts.isVariableDeclaration(d) ||
    d.name !== name ||
    !isModuleInitVarList(d.parent, model)
  )
    return undefined;
  for (let ancestor: ts.Node = d.parent.parent; ancestor && !ts.isFunctionLike(ancestor); ancestor = ancestor.parent) {
    if (ts.isWithStatement(ancestor)) return checker.resolveName(name.text, name, ts.SymbolFlags.Value, false);
  }
  return undefined;
}

export interface WithVarInitializer {
  readonly name: ts.Identifier;
  readonly initializer: ts.Expression;
}

/** A plain declaration creates its binding before the with statement. Each initializer
 * here can be evaluated without consulting the object environment for an RHS name. */
export function preparedWithVarInitializers(body: ts.Statement): readonly WithVarInitializer[] | undefined {
  const writes: WithVarInitializer[] = [];
  const collect = (statement: ts.Statement): boolean => {
    if (ts.isBlock(statement)) return statement.statements.length !== 0 && statement.statements.every(collect);
    if (!ts.isVariableStatement(statement) || !isVarDeclarationList(statement.declarationList)) return false;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isIdentifier(name)) return false;
      if (!initializer) continue;
      if (!preparedWithBindingName(name.text) || !isLiteralVarInitializer(initializer)) return false;
      writes.push({ name, initializer });
    }
    return true;
  };
  return collect(body) ? writes : undefined;
}

export function isLiteralVarInitializer(value: ts.Expression): boolean {
  return (
    ts.isStringLiteralLike(value) ||
    ts.isNumericLiteral(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  );
}

/**
 * Whether the selected pipeline can instantiate these script variables. A catch parameter
 * redeclaration, a function-local declaration and an unsupported with body keep their own rules.
 */
export function isModuleInitVarList(node: ts.Node | undefined, model: ScriptVarModel): boolean {
  if (node === undefined || !ts.isVariableDeclarationList(node) || !isVarDeclarationList(node)) return false;
  const owner = node.parent;
  if (
    !ts.isVariableStatement(owner) &&
    !(ts.isForStatement(owner) && owner.initializer === node) &&
    !(model === "with-for-in-of-heads" && (isPlainForInHead(owner, node) || isForOfVarHeadList(node)))
  )
    return false;
  for (let container: ts.Node = owner.parent; !ts.isSourceFile(container); container = container.parent) {
    if (ts.isWithStatement(container)) {
      if (model !== "with-for-in-of-heads" || preparedWithVarInitializers(container.statement) === undefined)
        return false;
    } else if (!SCRIPT_STATEMENT_CONTAINERS.has(container.kind)) return false;
    if (ts.isCatchClause(container) && catchParameterIsRedeclared(container, node.declarations)) return false;
  }
  return true;
}

/** (#8115) Whether `list` is the head of a `for (var … of o)` loop. */
export function isForOfVarHeadList(list: ts.Node | undefined): list is ts.VariableDeclarationList {
  return (
    list !== undefined &&
    ts.isVariableDeclarationList(list) &&
    isVarDeclarationList(list) &&
    ts.isForOfStatement(list.parent)
  );
}

/**
 * Whether a modelled `list` (`bindingDeclarationList`'s answer, so possibly
 * absent) belongs to a top-level statement (a `var` statement or a `for (;;)`
 * head, labelled or not), which runs before every later top-level statement.
 * A nested one may never run (lever L2). A label does not change whether its
 * statement runs, so this walks through labels.
 */
export function isTopLevelVarList(list: ts.VariableDeclarationList | undefined): boolean {
  if (list === undefined) return false;
  let statement: ts.Node = list.parent;
  while (ts.isLabeledStatement(statement.parent)) statement = statement.parent;
  return ts.isSourceFile(statement.parent);
}

/**
 * Whether `declaration` is a top-level `VariableStatement`'s own, numbered and
 * observed with the statements. Unlike {@link isTopLevelVarList} it does not
 * see through labels: it mirrors legacy's source-order pass and the Program
 * ABI's statement numbering, which take only direct children of the source
 * file (a labelled `var` statement is registered by the hoisting walk).
 */
export function isTopLevelStatementDeclaration(declaration: ts.Node): boolean {
  const statement = ts.isVariableDeclaration(declaration) ? declaration.parent.parent : undefined;
  return statement !== undefined && ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent);
}

/**
 * Whether `node` sits in a loop of its own function (or script), so its statement may run more than once: a
 * `var x;` there is reached again after `x` was written, and must not reset it.
 */
export function isInLoopOfOwnFunction(node: ts.Node): boolean {
  for (let cur = node.parent; cur && !ts.isFunctionLike(cur); cur = cur.parent)
    if (ts.isIterationStatement(cur, false)) return true;
  return false;
}

/** A for-in head that declares one identifier without an initializer: the key is its only write. */
function isPlainForInHead(owner: ts.Node, list: ts.VariableDeclarationList): boolean {
  if (!ts.isForInStatement(owner) || owner.initializer !== list || list.declarations.length !== 1) return false;
  const declaration = list.declarations[0]!;
  return ts.isIdentifier(declaration.name) && declaration.initializer === undefined;
}

/** Every modelled `var` list in `statement` under `model`, in source order. */
export function moduleInitVarLists(statement: ts.Statement, model: ScriptVarModel): ts.VariableDeclarationList[] {
  const lists: ts.VariableDeclarationList[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isVariableDeclarationList(node) && isModuleInitVarList(node, model)) lists.push(node);
    node.forEachChild(visit);
  };
  visit(statement);
  return lists;
}

const SCRIPT_STATEMENT_CONTAINERS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.Block,
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.LabeledStatement,
  ts.SyntaxKind.TryStatement,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.SwitchStatement,
  ts.SyntaxKind.CaseBlock,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.DefaultClause,
]);

/**
 * Whether one of `declarations` declares a name the catch parameter binds (B.3.5: a `var` in the catch body that
 * shares the parameter's name names the parameter there). With a pattern parameter that is an early error (B.3.5
 * exempts only an identifier), so a match refuses a program that does not compile anyway.
 */
export function catchParameterIsRedeclared(
  clause: ts.CatchClause,
  declarations: readonly ts.VariableDeclaration[],
): boolean {
  const parameter = clause.variableDeclaration?.name;
  if (parameter === undefined) return false;
  const names = (name: ts.BindingName): string[] =>
    ts.isIdentifier(name)
      ? [name.text]
      : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : names(element.name)));
  const parameterNames = new Set(names(parameter));
  return declarations.some((declaration) => names(declaration.name).some((name) => parameterNames.has(name)));
}

/** A modelled `var` list (`isModuleInitVarList`) has persistent globals; any other `var` still needs hoisting support. */
export function moduleInitContainsNestedVar(statements: readonly ts.Statement[], model: ScriptVarModel): boolean {
  const findVarDecl = (node: ts.Node): boolean => {
    if (
      isModuleInitVarList(node, model) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node)
    ) {
      return false;
    }
    if (ts.isVariableDeclarationList(node) && !isLetOrConstDeclarationList(node)) {
      return true;
    }
    return ts.forEachChild(node, findVarDecl) === true;
  };
  return statements.some(findVarDecl);
}
