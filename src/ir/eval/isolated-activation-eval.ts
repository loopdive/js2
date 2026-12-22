// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { annexBBlockFunctions, boundInScript } from "../../shared/annexb-block-functions.js";
import { ts } from "../../ts-api.js";
import { isProvidedGlobalName } from "../../shared/always-undefined-binding.js";
import { identifierWritesOf, isNonReferenceName, isBindingSiteName } from "../../shared/binding-writes.js";
import {
  sourceRunsDynamicCode,
  sourceNamesReflectiveRoute,
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceMayWriteUnspelledMember,
} from "../../shared/intrinsic-prototype-writes.js";
import { isStrictContext } from "../../shared/is-strict-function.js";
import { isNumericLoopIndex } from "../../shared/numeric-loop-index.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { namesBeforeScript } from "../analysis/ast-scope.js";
import { REALM_GLOBAL_NAMES } from "../program/builtin-prototype-keys.js";

/** The eval statement discards its result. The ordinary caller returns undefined after it. */
export function isolatedEvalOwner(site: ts.CallExpression): ts.FunctionExpression | ts.FunctionDeclaration | undefined {
  const stmt = site.parent;
  if (!ts.isExpressionStatement(stmt) || !ts.isBlock(stmt.parent) || stmt.parent.statements.length !== 1) return;
  const fn = stmt.parent.parent;
  if (
    !(ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)) ||
    fn.asteriskToken ||
    fn.modifiers?.length ||
    isStrictContext(stmt) ||
    ts.isExternalModule(site.getSourceFile())
  )
    return;
  if (
    !fn.parameters.every((p) => ts.isIdentifier(p.name) && safeName(p.name.text) && !p.initializer && !p.dotDotDotToken)
  )
    return;
  return fn;
}

function safeName(name: string): boolean {
  return name !== "eval" && name !== "arguments" && !name.startsWith("__js2wasm_dynamic_function_");
}

function constant(node: ts.Expression): boolean {
  return (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  );
}

/**
 * A call is transparent to this activation when every value that could reach its callee comes from inside
 * it. Follow binding copies to a fixed point across branches and function bodies. A primitive candidate can
 * still throw an ordinary TypeError. Reads of external vars and incoming parameters may carry user callables.
 */
function internalCallees(
  script: ts.SourceFile,
  locals: ReadonlySet<string>,
  incoming: ReadonlySet<string>,
): Set<string> {
  const unknown = new Set(incoming);
  const copies = new Map<string, Set<string>>();
  const copy = (target: ts.Node, value: ts.Expression | undefined) => {
    if (!ts.isIdentifier(target) || !value || constant(value)) return;
    if (!ts.isIdentifier(value) || !locals.has(value.text)) {
      unknown.add(target.text);
      return;
    }
    const targets = copies.get(value.text) ?? new Set<string>();
    targets.add(target.text);
    copies.set(value.text, targets);
  };
  const walk = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      copy(node.left, node.right);
    if (ts.isVariableDeclaration(node)) copy(node.name, node.initializer);
    ts.forEachChild(node, walk);
  };
  walk(script);
  for (const name of unknown) for (const target of copies.get(name) ?? []) unknown.add(target);
  return new Set([...locals].filter((name) => !unknown.has(name)));
}

/** The bindings an admitted text may read or write, and the callees proven internal to its evaluation. */
interface IsolatedScope {
  readonly names: ReadonlySet<string>;
  readonly incoming: ReadonlySet<string>;
  readonly callees: ReadonlySet<string>;
}

/** Only side-effect-free reads and ordinary binding writes can run unless the callee is proven internal.
 * The check walks escaping function bodies too, since they retain this environment after eval returns. */
function isolatedScript(
  script: ts.SourceFile,
  names: ReadonlySet<string>,
  locals: ReadonlySet<string>,
  incoming: ReadonlySet<string>,
): boolean {
  const scope: IsolatedScope = { names, incoming, callees: internalCallees(script, locals, incoming) };
  return isolatedStatements(script.statements, scope);
}

function isolatedValue(node: ts.Expression, scope: IsolatedScope): boolean {
  if (constant(node) || (ts.isIdentifier(node) && scope.names.has(node.text))) return true;
  if (ts.isParenthesizedExpression(node) || ts.isTypeOfExpression(node) || ts.isVoidExpression(node))
    return isolatedValue(node.expression, scope);
  // Deleting a parameter binding is an observable `false`, never a deletion.
  if (ts.isDeleteExpression(node)) return ts.isIdentifier(node.expression) && scope.incoming.has(node.expression.text);
  return (
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    ts.isIdentifier(node.expression) &&
    scope.callees.has(node.expression.text) &&
    node.arguments.every((arg) => isolatedValue(arg, scope))
  );
}

function isolatedStatements(list: readonly ts.Statement[], scope: IsolatedScope): boolean {
  return list.every((stmt) => isolatedStatement(stmt, scope));
}

function isolatedStatement(stmt: ts.Statement, scope: IsolatedScope): boolean {
  if (ts.isBlock(stmt)) return isolatedStatements(stmt.statements, scope);
  if (ts.isEmptyStatement(stmt)) return true;
  if (ts.isReturnStatement(stmt)) return !stmt.expression || isolatedValue(stmt.expression, scope);
  if (ts.isBreakStatement(stmt)) return !stmt.label && !!ts.findAncestor(stmt, ts.isSwitchStatement);
  if (ts.isSwitchStatement(stmt))
    return (
      isolatedValue(stmt.expression, scope) &&
      stmt.caseBlock.clauses.every(
        (clause) =>
          (!ts.isCaseClause(clause) || isolatedValue(clause.expression, scope)) &&
          isolatedStatements(clause.statements, scope),
      )
    );
  if (ts.isIfStatement(stmt))
    return (
      isolatedValue(stmt.expression, scope) &&
      isolatedStatement(stmt.thenStatement, scope) &&
      (!stmt.elseStatement || isolatedStatement(stmt.elseStatement, scope))
    );
  if (ts.isFunctionDeclaration(stmt) || ts.isVariableStatement(stmt)) return isolatedDeclaration(stmt, scope);
  if (!ts.isExpressionStatement(stmt)) return false;
  const expr = stmt.expression;
  if (!ts.isBinaryExpression(expr)) return isolatedValue(expr, scope);
  return (
    expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(expr.left) &&
    scope.names.has(expr.left.text) &&
    isolatedValue(expr.right, scope)
  );
}

/** A parameterless plain function whose body is admitted, or `var`s of plain names with admitted initializers. */
function isolatedDeclaration(stmt: ts.FunctionDeclaration | ts.VariableStatement, scope: IsolatedScope): boolean {
  if (ts.isFunctionDeclaration(stmt))
    return (
      !!stmt.name &&
      safeName(stmt.name.text) &&
      !stmt.modifiers?.length &&
      !stmt.asteriskToken &&
      !stmt.parameters.length &&
      !!stmt.body &&
      isolatedStatements(stmt.body.statements, scope)
    );
  return (
    !(stmt.declarationList.flags & ts.NodeFlags.BlockScoped) &&
    stmt.declarationList.declarations.every(
      (d) =>
        ts.isIdentifier(d.name) && safeName(d.name.text) && (!d.initializer || isolatedValue(d.initializer, scope)),
    )
  );
}

/** A global may be written under a name no proof reads: the global object escapes or a member is installed
 * under a computed key. */
function mayWriteGlobalUnseen(file: ts.SourceFile): boolean {
  return sourceMayWriteGlobalObject(file) || sourceMayWriteUnspelledMember(file);
}

/** The caller's file may replace `eval` or write a global unseen, so the site may not run the verified text. */
function callerMayRedirectEval(entry: ts.SourceFile, closedSites: ReadonlySet<ts.Node>): boolean {
  return mayWriteGlobalUnseen(entry) || sourceMayWriteBindingUnseen(entry, "eval", { closedSites });
}

/** Refuse typed or competing homes: a second declaration with an initializer or a function of the same name can
 * participate in file-local value proofs that cannot see the called source's writes. */
function uninitializedGlobals(entry: ts.SourceFile, closedSites: ReadonlySet<ts.Node>): ReadonlySet<string> {
  const unique = new Map<string, ts.Identifier>();
  const repeated = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isBindingSiteName(node)) {
      if (unique.has(node.text)) repeated.add(node.text);
      else unique.set(node.text, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(entry);
  const names = new Set<string>();
  for (const [name, id] of unique) {
    const d = id.parent;
    if (
      !ts.isVariableDeclaration(d) ||
      d.name !== id ||
      d.initializer ||
      !ts.isVariableDeclarationList(d.parent) ||
      d.parent.flags & ts.NodeFlags.BlockScoped ||
      !ts.isVariableStatement(d.parent.parent) ||
      d.parent.parent.parent !== entry ||
      repeated.has(name)
    )
      continue;
    if (
      safeName(name) &&
      !isProvidedGlobalName(name) &&
      !REALM_GLOBAL_NAMES.has(name) &&
      !Object.hasOwn(Object.prototype, name) &&
      !sourceMayWriteBindingUnseen(entry, name, { memberWritesOnly: true, closedSites })
    )
      names.add(name);
  }
  return names;
}

/** Eval's fresh deletable var bindings can be represented by ordinary function locals only if neither
 * their deletion nor inspection of either activation is reachable. Outer reads/writes require an ordinary script-var home. */
export function hasIsolatedEvalBindings(
  site: ts.CallExpression,
  sourceFile: ts.SourceFile,
  declaredNames: Iterable<string>,
  inputNames: readonly string[],
  closedSites: ReadonlySet<ts.Node>,
): boolean {
  const entry = site.getSourceFile();
  if (callerMayRedirectEval(entry, closedSites)) return false;
  const locals = new Set(declaredNames);
  const incoming = new Set(inputNames);
  const names = new Set([...locals, ...incoming]);
  if (![...names].every(safeName)) return false;
  for (const name of uninitializedGlobals(entry, closedSites)) names.add(name);
  if (isolatedScript(sourceFile, names, locals, incoming)) return true;
  return inputNames.length === 0 && isolatedCatchCopy(site, sourceFile);
}

/** (#8282) A parameterless activation can keep a catch-shadowed Annex B
 * copy in its own function scope. No other declarations, delete (eval
 * bindings are deletable), frame inspection or external stores. */
function isolatedCatchCopy(site: ts.CallExpression, file: ts.SourceFile): boolean {
  const blocks = annexBBlockFunctions(file);
  if (
    !blocks.some(
      ({ declaration, writesVar }) =>
        writesVar &&
        ts.findAncestor(declaration, (node) => {
          if (!ts.isCatchClause(node)) return false;
          const param = node.variableDeclaration?.name;
          return !!param && ts.isIdentifier(param) && param.text === declaration.name.text;
        }),
    )
  )
    return false;
  const allowed = new Set<ts.Node>(blocks.map((b) => b.declaration));
  const unsupported = (node: ts.Node): boolean => {
    if (ts.isDeleteExpression(node) || ts.isClassLike(node) || ts.isVariableDeclarationList(node)) return true;
    if (
      ts.isVariableDeclaration(node) &&
      (!ts.isCatchClause(node.parent) || !ts.isIdentifier(node.name) || !safeName(node.name.text))
    )
      return true;
    if (
      ts.isFunctionLike(node) &&
      (!allowed.has(node) ||
        node.parameters.length ||
        !ts.isFunctionDeclaration(node) ||
        node.modifiers?.length ||
        node.asteriskToken)
    )
      return true;
    return ts.forEachChild(node, unsupported) === true;
  };
  return (
    !unsupported(file) &&
    !mayInspectActivation(site.getSourceFile()) &&
    !mayInspectActivation(file) &&
    !sourceRunsDynamicCode(file) &&
    !sourceNamesReflectiveRoute(file) &&
    !mayWriteGlobalUnseen(file) &&
    !reachesCallerEnvironment(file, namesBeforeScript(site), new Set())
  );
}

/** Reads reached through a computed member or a reflective primitive can recover an active
 * function or its arguments. The Wasm script initializer carries no reflective function frame. */
const frameProperties = new Set([
  "caller",
  "callee",
  "arguments",
  "stack",
  "captureStackTrace",
  "prepareStackTrace",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "__lookupGetter__",
  "__lookupSetter__",
]);

function mayInspectActivation(file: ts.SourceFile): boolean {
  const observes = (node: ts.Node): boolean => {
    if (
      ts.isIdentifier(node) &&
      frameProperties.has(node.text) &&
      (node.text !== "arguments" ||
        isNonReferenceName(node) ||
        ts.isBindingElement(node.parent) ||
        ts.isShorthandPropertyAssignment(node.parent))
    )
      return true;
    if (ts.isStringLiteralLike(node) && frameProperties.has(node.text)) return true;
    const key = ts.isElementAccessExpression(node)
      ? node.argumentExpression
      : ts.isComputedPropertyName(node)
        ? node.expression
        : undefined;
    if (key) {
      const known = constantStringValue(key);
      if (known === undefined ? !isNumericLoopIndex(key) : frameProperties.has(known)) return true;
    }
    return ts.forEachChild(node, observes) === true;
  };
  return observes(file);
}

/** A reference or write of the text that the called Script block cannot reproduce: a lost `this`, `super`,
 * `import` or `with`, a name the caller's scopes could bind, or a store that does not stay in the text's own
 * lexical bindings or reach an uninitialized script var. */
function reachesCallerEnvironment(
  node: ts.Node,
  callerNames: ReadonlySet<string>,
  globals: ReadonlySet<string>,
): boolean {
  if (
    node.kind === ts.SyntaxKind.ImportKeyword ||
    node.kind === ts.SyntaxKind.ThisKeyword ||
    node.kind === ts.SyntaxKind.SuperKeyword ||
    ts.isMetaProperty(node) ||
    ts.isWithStatement(node)
  )
    return true;
  if (
    ts.isIdentifier(node) &&
    !isNonReferenceName(node) &&
    !isBindingSiteName(node) &&
    (!safeName(node.text) || callerNames.has(node.text))
  )
    return true;
  if (
    !ts.isVariableDeclaration(node) &&
    identifierWritesOf(node).some(
      ({ target }) => !isBindingSiteName(target) && !boundInScript(target) && !globals.has(target.text),
    )
  )
    return true;
  return ts.forEachChild(node, (child) => reachesCallerEnvironment(child, callerNames, globals)) === true;
}

/** The text with every Annex B block function rewritten to a discarded named function expression, which keeps
 * its text and leaves its name private; undefined when a read could observe the dropped binding. An effective var
 * copy also needs a whole-text non-use proof and must not alias a caller parameter. */
function withoutBlockFunctionBindings(script: ts.SourceFile, formalNames: readonly string[]): string | undefined {
  let text = script.text;
  for (const { declaration, scope, writesVar } of [...annexBBlockFunctions(script)].reverse()) {
    const name = declaration.name.text;
    if (writesVar && formalNames.includes(name)) return;
    const observes = (node: ts.Node): boolean =>
      node !== declaration &&
      ((ts.isIdentifier(node) && node.text === name) || ts.forEachChild(node, observes) === true);
    if (observes(writesVar ? script : scope)) return;
    const start = declaration.getStart(script);
    text = text.slice(0, start) + "(" + text.slice(start, declaration.end) + ");" + text.slice(declaration.end);
  }
  return text;
}

/** A called script block supplies exactly the fresh lexical environment of this eval. It has no
 * function activation of its own, so the text must declare no var (the caller checks this on the names it has already
 * folded), and every external reference must resolve through to the same script environment from the call site. */
export function lexicalEvalBlockText(
  site: ts.CallExpression,
  formalNames: readonly string[],
  script: ts.SourceFile,
  closedSites: ReadonlySet<ts.Node>,
): string | undefined {
  const entry = site.getSourceFile();
  if (
    callerMayRedirectEval(entry, closedSites) ||
    mayInspectActivation(entry) ||
    mayInspectActivation(script) ||
    sourceRunsDynamicCode(script) ||
    sourceNamesReflectiveRoute(script) ||
    mayWriteGlobalUnseen(script) ||
    reachesCallerEnvironment(script, namesBeforeScript(site), uninitializedGlobals(entry, closedSites))
  )
    return;
  const text = withoutBlockFunctionBindings(script, formalNames);
  return text === undefined ? undefined : `{\n${text}\n}`;
}
