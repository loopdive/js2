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
import { ARRAY_UNSCOPABLES } from "./contracts/array-unscopables.js";
import { opensVarScope } from "./var-scopes.js";

/** A `var` list: not `let`, `const`, `using` or `await using`. */
export function isVarDeclarationList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using | ts.NodeFlags.AwaitUsing)) === 0;
}

/** An `await using` list, whose resources the end of its scope disposes of and awaits. */
export function isAwaitUsingDeclarationList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing;
}

/** A resource list, `using` or `await using`, whose resources the end of its scope disposes of. */
export function isResourceDeclarationList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & ts.NodeFlags.Using) !== 0;
}

/** Whether `node` declares resources of the statement list it is in. */
export function isResourceStatement(node: ts.Node): node is ts.VariableStatement {
  return ts.isVariableStatement(node) && isResourceDeclarationList(node.declarationList);
}

/** A list whose bindings are immutable: `const`, `using` or `await using`. */
export function isConstantDeclarationList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Using)) !== 0;
}

/** How the names of `list` are bound: those of resources as `const` binds them. */
export function declarationListKind(list: ts.VariableDeclarationList): "const" | "let" | "var" {
  if (isConstantDeclarationList(list)) return "const";
  return isVarDeclarationList(list) ? "var" : "let";
}

/**
 * `node` is the `X` of a `var X` without an initializer in its file's global scope. A `for (var X in o)` or `of` head
 * is one too, though its loop writes `X`. Only a function, a static block (§15.7.11) and a namespace have a `var`
 * scope of their own; a class body needs no test of its own, for its `var`s are in one of its functions or static blocks.
 */
export function isValuelessGlobalVar(
  node: ts.Node,
): node is ts.VariableDeclaration & { readonly name: ts.Identifier; readonly parent: ts.VariableDeclarationList } {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.initializer === undefined &&
    ts.isVariableDeclarationList(node.parent) &&
    isVarDeclarationList(node.parent) &&
    (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient) === 0 &&
    !ts.findAncestor(
      node.parent,
      (scope) => ts.isFunctionLike(scope) || ts.isClassStaticBlockDeclaration(scope) || ts.isModuleDeclaration(scope),
    )
  );
}

/** (#7672) The `var`s that repeat a global of the realm and bind nothing, with their names (`valuelessGlobalVars`). */
export type RepeatedGlobals = ReadonlyMap<ts.Node, string>;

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
 *   (#8115) any head `isStoringVarHeadList` takes (the Prepared producer, whose for-in and for-of lowerings write each
 *   step's value into those script vars), a list in a `with` body, and (#8299) a list in a catch block that redeclares
 *   the catch's simple parameter (B.3.5) by identifiers or in such a head, whose writes of that name the Prepared
 *   lowering resolves to the parameter (`namesSimpleCatchParameter`).
 *
 * The model also names its pipeline where the two differ in what they own: (#7685) only the Prepared producer's IR
 * owns an ES module's storage, so only under its model do a module's nested lists bind module-init globals
 * (`isModuleInitGlobalDeclaration`).
 *
 * No caller has a default: each names its model.
 */
export type ScriptVarModel = "statement-and-for-heads" | "with-for-in-of-heads";

// Array.prototype @@unscopables is the one built-in exception to a plain HasProperty lookup: refuse the names it
// can mask.
const UNSCOPABLE_NAMES: ReadonlySet<string> = new Set(ARRAY_UNSCOPABLES);

/** Names for which a native object-environment lookup can use HasProperty alone. */
export function preparedWithBindingName(name: string): boolean {
  return !UNSCOPABLE_NAMES.has(name);
}

/**
 * The binding a name in a `with` statement (a function in its body included) has past the object environment, which
 * TypeScript's symbol-at-location suppresses there: the reference resolves through the record first, then to this
 * binding.
 */
export function withBodyReferenceSymbol(name: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  return ts.findAncestor(name.parent, ts.isWithStatement)
    ? checker.resolveName(name.text, name, ts.SymbolFlags.Value, false)
    : undefined;
}

/**
 * Whether `node` runs in a `with` body of its own function (or script), or of one around it where `anyFunction`, under
 * the statement's object environment.
 */
export function isInWithBody(node: ts.Node, anyFunction = false): boolean {
  for (
    let child = node, parent = node.parent;
    parent && (anyFunction || !ts.isFunctionLike(parent));
    child = parent, parent = child.parent
  )
    if (ts.isWithStatement(parent) && parent.statement === child) return true;
  return false;
}

/** The `with` statements whose bodies hold `node`, its functions crossed, outermost first. */
export function enclosingWithStatements(node: ts.Node): ts.WithStatement[] {
  const statements: ts.WithStatement[] = [];
  for (let child = node, parent = node.parent; parent; child = parent, parent = child.parent)
    if (ts.isWithStatement(parent) && parent.statement === child) statements.unshift(parent);
  return statements;
}

/**
 * Whether the selected pipeline can instantiate these script variables. A function-local declaration, and a `with`
 * body or a catch parameter redeclaration the model does not resolve (`ScriptVarModel`), keep their own rules.
 */
export function isModuleInitVarList(node: ts.Node | undefined, model: ScriptVarModel): boolean {
  if (node === undefined || !ts.isVariableDeclarationList(node) || !isVarDeclarationList(node)) return false;
  const owner = node.parent;
  if (
    !ts.isVariableStatement(owner) &&
    !(ts.isForStatement(owner) && owner.initializer === node) &&
    !(model === "with-for-in-of-heads" && (isPlainForInHead(owner, node) || isStoringVarHeadList(node)))
  )
    return false;
  for (let container: ts.Node = owner.parent; !ts.isSourceFile(container); container = container.parent) {
    if (ts.isWithStatement(container)) {
      if (model !== "with-for-in-of-heads") return false;
    } else if (!SCRIPT_STATEMENT_CONTAINERS.has(container.kind)) return false;
    if (
      ts.isCatchClause(container) &&
      catchParameterIsRedeclared(container, node.declarations) &&
      (model !== "with-for-in-of-heads" || !catchRedeclarationWritesParameter(container, node))
    )
      return false;
  }
  return true;
}

/** (#8115) Whether `list` is the head of a `for (var … of o)` loop, or the pattern of a `for (var [a] in o)` one. */
export function isStoringVarHeadList(list: ts.Node | undefined): list is ts.VariableDeclarationList {
  return (
    list !== undefined &&
    ts.isVariableDeclarationList(list) &&
    isVarDeclarationList(list) &&
    (ts.isForOfStatement(list.parent) ||
      (ts.isForInStatement(list.parent) && !ts.isIdentifier(list.declarations[0]!.name)))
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
  return ts.isVariableDeclaration(declaration) && isTopLevelStatementList(declaration.parent);
}

/** Whether `list` is a top-level `VariableStatement`'s. It has no declaration after a syntax error (`var const = 1`). */
export function isTopLevelStatementList({ parent }: ts.VariableDeclaration["parent"]): boolean {
  return ts.isVariableStatement(parent) && ts.isSourceFile(parent.parent);
}

/** Whether `declaration` is a declarator without a type of a top-level `var` statement ({@link isTopLevelStatementDeclaration}). */
export function isUntypedTopLevelVar(declaration: ts.Node): declaration is ts.VariableDeclaration {
  return (
    ts.isVariableDeclaration(declaration) &&
    !declaration.type &&
    isTopLevelStatementDeclaration(declaration) &&
    isVarDeclarationList(declaration.parent as ts.VariableDeclarationList)
  );
}

/**
 * Whether `node` sits in a loop of its own function (or script), so its statement may run more than once: a
 * `var x;` there is reached again after `x` was written, and must not reset it.
 */
export function isInLoopOfOwnFunction(node: ts.Node): boolean {
  for (let cur = node.parent; cur && !opensVarScope(cur); cur = cur.parent)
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
  const parameterNames = new Set(bindingNames(parameter));
  return declarations.some((declaration) => bindingNames(declaration.name).some((name) => parameterNames.has(name)));
}

function bindingNames(name: ts.BindingName): string[] {
  return ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : bindingNames(element.name)));
}

/** The parameter of `clause` when it is simple, the only kind a `var` of the catch block may redeclare (B.3.5). */
function simpleCatchParameter(clause: ts.CatchClause): ts.Identifier | undefined {
  const name = clause.variableDeclaration?.name;
  return name !== undefined && ts.isIdentifier(name) ? name : undefined;
}

/**
 * (#8299) Whether the Prepared lowering writes `clause`'s parameter wherever `list` redeclares it: the parameter is
 * simple, and `list` is a storing head or each declarator naming the parameter is an identifier. Both assign through
 * the scope (`namesSimpleCatchParameter`); a pattern declarator's leaf would write the script var's global instead.
 */
function catchRedeclarationWritesParameter(clause: ts.CatchClause, list: ts.VariableDeclarationList): boolean {
  const parameter = simpleCatchParameter(clause)?.text;
  return (
    parameter !== undefined &&
    (list.declarations.every(
      (declaration) => ts.isIdentifier(declaration.name) || !bindingNames(declaration.name).includes(parameter),
    ) ||
      isStoringVarHeadList(list))
  );
}

/**
 * (#8299, B.3.5) Whether `name`, bound by a `var` declaration of its function or script, sits in the block of a catch
 * of that function or script whose simple parameter has the same name. There the name is the parameter's, so the
 * declaration's write assigns the parameter while the `var` binding belongs to the function or script.
 */
export function namesSimpleCatchParameter(name: ts.Identifier): boolean {
  for (
    let child: ts.Node = name, parent = name.parent;
    parent && !opensVarScope(parent);
    child = parent, parent = child.parent
  ) {
    if (ts.isCatchClause(parent) && parent.block === child && simpleCatchParameter(parent)?.text === name.text)
      return true;
  }
  return false;
}

/**
 * A modelled `var` list (`isModuleInitVarList`) has persistent globals; any other `var` still needs hoisting support.
 * (#8591) So does a resource list outside the Prepared producer, whose lowering disposes one.
 */
export function moduleInitContainsNestedVar(statements: readonly ts.Statement[], model: ScriptVarModel): boolean {
  const findVarDecl = (node: ts.Node): boolean => {
    if (isModuleInitVarList(node, model) || opensVarScope(node)) {
      return false;
    }
    if (ts.isVariableDeclarationList(node)) {
      const lexical =
        model === "with-for-in-of-heads" ? !isVarDeclarationList(node) : isLetOrConstDeclarationList(node);
      if (!lexical) return true;
    }
    return ts.forEachChild(node, findVarDecl) === true;
  };
  return statements.some(findVarDecl);
}
