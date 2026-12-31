// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Every store into a bare identifier binding, enumerated once for every
 * analysis that asks who writes a binding and with what.
 *
 * - (#6992) The closure-capture / loop-boxing scans ask only WHETHER an
 *   identifier is written ({@link isLexicalBindingWrite},
 *   {@link varDeclaratorWrittenNames}). They used to recognise `x = …`,
 *   compound assignment and `++`/`--` only, so a write through a destructuring
 *   target, a for-in/for-of head or a `var` re-declaration left the capture
 *   by-value and the closure read a stale snapshot.
 * - (#4495) The slot-widening analyses — module bindings
 *   (`ir/modules/heterogeneous-module-bindings.ts`), function locals
 *   (`codegen/analysis/mixed-assignment-carrier.ts`) and the numeric-local
 *   proof (`codegen/numeric-property-analysis.ts`) — also ask WHAT is stored.
 *   A string-initialised binding written by `[x] = [f()]` kept its native-string
 *   slot, whose coercion answers `null` for a non-string by design, and the
 *   next `'' + x` trapped. The oracle half of that answer is
 *   `identifierWriteFact` / `identifierWriteTag` in `checker/oracle.ts`.
 *
 * Both questions are answered by {@link identifierWritesOf}, so the scans
 * cannot disagree on what a write is. Pure AST: no checker, no CodegenContext —
 * it sits in `src/shared` so `src/ir` and `src/codegen` share it without a
 * codegen<->ir import edge.
 */
import { withBodyReferenceSymbol } from "./var-declaration-lists.js";
import { ts } from "../ts-api.js";

/** What one store writes into its target. */
type WriteSource =
  /**
   * The value of `expr`: a plain or logical assignment's right operand, a
   * literal source element or property, a default, a `var` initializer — and
   * for `x += v` the assignment itself, whose type is the stored result.
   */
  | { readonly kind: "value"; readonly expr: ts.Expression }
  /** An element iterated from `iterable`: a for-of head, or an array-pattern element of a non-literal source. */
  | { readonly kind: "element"; readonly iterable: ts.Expression }
  /** Property `key` of `object`: an object-pattern property of a non-literal source. */
  | { readonly kind: "property"; readonly object: ts.Expression; readonly key: string }
  /** A ToNumeric result: `++`, `--`, `-=`, `*=`, … */
  | { readonly kind: "numeric" }
  /** A for-in property key, always a string. */
  | { readonly kind: "key" }
  /** A rest element's fresh Array or Object. */
  | { readonly kind: "rest" }
  /** A value the syntax does not name: a nested pattern under a non-literal source, an absent element, a computed key. */
  | { readonly kind: "unknown" };

/** One store into an identifier binding. */
export type IdentifierWrite = WriteSource & { readonly target: ts.Identifier };

const UNKNOWN: WriteSource = { kind: "unknown" };
const REST: WriteSource = { kind: "rest" };
const KEY: WriteSource = { kind: "key" };

/** Shared result for the (overwhelmingly common) node that stores nothing — no per-node allocation. */
const NO_WRITES: readonly IdentifierWrite[] = Object.freeze([]);

/** Logical assignments store their right operand, conditionally. */
const LOGICAL_ASSIGNMENTS: ReadonlySet<ts.SyntaxKind> = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** `=` and every compound and logical assignment. */
export function isAssignmentOperator(operator: ts.SyntaxKind): boolean {
  return operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
}

/** Whether an assignment stores its right operand itself: `=`, and `&&=`, `||=` and `??=` where they store. */
export function storesRightOperand(operator: ts.SyntaxKind): boolean {
  return operator === ts.SyntaxKind.EqualsToken || LOGICAL_ASSIGNMENTS.has(operator);
}

/** Compound assignments whose write-back is always a Number or a BigInt — every one but `+=` and the logical forms. */
const NUMERIC_COMPOUND_ASSIGNMENTS: ReadonlySet<ts.SyntaxKind> = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
]);

/**
 * The binding an identifier reads. A shorthand property name has its own symbol, distinct from its value's. A name in a
 * `with` body reads it past the object environment.
 */
export function identifierValueSymbol(checker: ts.TypeChecker, identifier: ts.Identifier): ts.Symbol | undefined {
  return ts.isShorthandPropertyAssignment(identifier.parent) && identifier.parent.name === identifier
    ? checker.getShorthandAssignmentValueSymbol(identifier.parent)
    : (checker.getSymbolAtLocation(identifier) ?? withBodyReferenceSymbol(identifier, checker));
}

/** Whether a declaration stands in a library's declaration file, not in the program. */
const isLibraryDeclaration = (declaration: ts.Declaration): boolean => declaration.getSourceFile().isDeclarationFile;

/**
 * What the program declares a name as. A Script's `function parseInt(s) { … }` hides the global function, but TypeScript
 * merges the two into one symbol, whose value declaration is the library's.
 */
export function ownValueDeclaration({ valueDeclaration, declarations }: ts.Symbol): ts.Declaration | undefined {
  const hidden = valueDeclaration !== undefined && isLibraryDeclaration(valueDeclaration);
  return (hidden && declarations?.find((declaration) => !isLibraryDeclaration(declaration))) || valueDeclaration;
}

/** The function declarations that the program gives a name, without a hidden library one. */
export const ownFunctionDeclarations = ({ declarations = [] }: ts.Symbol): ts.FunctionDeclaration[] =>
  declarations.filter(ts.isFunctionDeclaration).filter((declaration) => !isLibraryDeclaration(declaration));

/** `symbol`, or the one that it imports. */
export const importedSymbol = (checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined =>
  symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;

/** True for a compound assignment operator whose write-back is ToNumeric (`-=`, `**=`, `|=`, …). */
export function isNumericCompoundAssignment(operator: ts.SyntaxKind): boolean {
  return NUMERIC_COMPOUND_ASSIGNMENTS.has(operator);
}

/** Parentheses only, for callers whose shape predicates must not look through TS type wrappers. */
export function stripParens(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  return expr;
}

/** The outermost parenthesized expression wrapping `expr` (itself when unwrapped). */
export function outermostParenthesized(expr: ts.Expression): ts.Expression {
  let node: ts.Expression = expr;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
}

const dynamicScopeCache = new WeakMap<ts.Node, { readonly withStatement: boolean; readonly directEval: boolean }>();

function dynamicScopeOf(root: ts.Node): { readonly withStatement: boolean; readonly directEval: boolean } {
  const cached = dynamicScopeCache.get(root);
  if (cached !== undefined) return cached;
  let withStatement = false;
  let directEval = false;
  const visit = (n: ts.Node): void => {
    if (withStatement && directEval) return;
    if (ts.isWithStatement(n)) withStatement = true;
    if (ts.isCallExpression(n)) {
      const callee = stripParens(n.expression);
      directEval ||= ts.isIdentifier(callee) && callee.text === "eval";
    }
    ts.forEachChild(n, visit);
  };
  visit(root);
  const scope = { withStatement, directEval };
  dynamicScopeCache.set(root, scope);
  return scope;
}

/** `with` anywhere, or a direct `eval(...)` call, in the subtree: names resolve outside checker identity. */
export function hasDynamicScope(root: ts.Node): boolean {
  const scope = dynamicScopeOf(root);
  return scope.withStatement || scope.directEval;
}

/**
 * `with` anywhere in the subtree: a name may resolve to an object's property, outside every declaration.
 * `sourceNamesReflectiveRoute` (intrinsic-prototype-writes.ts) also counts `with` as a reflective route.
 */
export function hasWithStatement(root: ts.Node): boolean {
  return dynamicScopeOf(root).withStatement;
}

/**
 * `node` is the name a local declaration binds: a variable (a `catch (x)` binding is one), parameter, binding element,
 * function or class.
 */
export function isDeclaredLocalName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent)) &&
    parent.name === node
  );
}

/**
 * `node` is the name a declaration binds: a local declaration's (`x` in `var x`, `function x() {}`) or an import's
 * (`import { x } from …`).
 */
export function isBindingSiteName(node: ts.Identifier): boolean {
  if (isDeclaredLocalName(node)) return true;
  const parent = node.parent;
  return (
    (ts.isImportSpecifier(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportClause(parent) ||
      ts.isImportEqualsDeclaration(parent)) &&
    parent.name === node
  );
}

/**
 * `id` names no value: a member (`o.X`, `{ X: 1 }`, `get X() {}`), a local declaration (`var X`, `function X() {}`),
 * a qualified name's right side or a label (`X:`, `break X`). Every other identifier counts as a reference, including
 * a shorthand property (`{ X }`), a binding element's key (`var { X: y } = o`), an export specifier (`export { X }`)
 * and an import's local name: counting one too many is the safe side for every caller.
 */
export function isNonReferenceName(id: ts.Identifier): boolean {
  const parent = id.parent;
  // A source parsed without parent pointers (a unit test's `createSourceFile`) has none.
  if (parent === undefined) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return true;
  if (ts.isQualifiedName(parent) && parent.right === id) return true;
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === id
  )
    return true;
  return isDeclaredLocalName(id) || ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent);
}

/** `node` stands for a variable, where it is declared or used. Like {@link isNonReferenceName} it counts too many. */
export const namesVariable = (node: ts.Identifier): boolean => isDeclaredLocalName(node) || !isNonReferenceName(node);

/**
 * A node in a type position, which the emitted program erases: it reads no binding at run time. That is a type
 * annotation or argument, a type alias, interface or type parameter, a type-level `typeof`, a type-only import or
 * export, and an `implements` or interface `extends` clause. The expression of a class `extends` clause and of an
 * instantiation expression (`f<number>`) is evaluated, so it is not one; their type arguments are.
 */
export function isTypePosition(node: ts.Node): boolean {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent;
    if (ts.isExpressionWithTypeArguments(parent)) return parent.expression !== child || isTypeOnlyHeritage(parent);
    if (ts.isTypeNode(parent) || ts.isTypeOnlyImportOrExportDeclaration(parent)) return true;
    if (ts.isTypeAliasDeclaration(parent) || ts.isInterfaceDeclaration(parent) || ts.isTypeParameterDeclaration(parent))
      return true;
    // Every name of a dotted reference (`ns.I`) is decided by where the whole reference stands.
    if (ts.isPropertyAccessExpression(parent)) continue;
    if (ts.isExpression(parent) || ts.isStatement(parent)) return false;
  }
  return false;
}

/** An `implements` clause or an interface's `extends` clause: the clauses that name types, not values. */
function isTypeOnlyHeritage(heritage: ts.ExpressionWithTypeArguments): boolean {
  const clause = heritage.parent;
  return (
    ts.isHeritageClause(clause) &&
    (clause.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(clause.parent))
  );
}

/** A comma expression `a, b`: its value is its right side's. */
export function isCommaExpression(expr: ts.Expression): expr is ts.BinaryExpression {
  return ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.CommaToken;
}

/** Parentheses and TS type wrappers (`as`, `!`, `satisfies`, `<T>x`) — transparent around a target or a source. */
export function skipOuterExpressions(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isTypeAssertionExpression(expr)
  ) {
    expr = expr.expression;
  }
  return expr;
}

/** Literal property-name text, or undefined for a computed / private name or a nested binding pattern. */
function literalKey(name: ts.PropertyName | ts.BindingName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : undefined;
}

/**
 * What the array-pattern element at `index` receives from `source`: the paired
 * element of a spread-free array literal, an element of a non-literal source,
 * and unknown otherwise (an absent literal element is `undefined`).
 */
function arrayElementSource(source: ts.Expression | undefined, index: number): WriteSource {
  if (!source || ts.isObjectLiteralExpression(source)) return UNKNOWN;
  if (!ts.isArrayLiteralExpression(source)) return { kind: "element", iterable: source };
  if (source.elements.some((e) => ts.isSpreadElement(e))) return UNKNOWN;
  const element = source.elements[index];
  return element && !ts.isOmittedExpression(element) ? { kind: "value", expr: element } : UNKNOWN;
}

/**
 * What the object-pattern property `name` receives from `source`: the value of
 * a spread-free object literal naming it, property `name` of a non-literal
 * source, and unknown otherwise.
 */
function propertySource(source: ts.Expression | undefined, name: ts.PropertyName | ts.BindingName): WriteSource {
  const key = literalKey(name);
  if (!source || key === undefined || ts.isArrayLiteralExpression(source)) return UNKNOWN;
  if (!ts.isObjectLiteralExpression(source)) return { kind: "property", object: source, key };
  let found: WriteSource = UNKNOWN;
  for (const property of source.properties) {
    if (ts.isSpreadAssignment(property)) return UNKNOWN;
    const propertyName = literalKey(property.name);
    if (propertyName === undefined) return UNKNOWN;
    if (propertyName !== key) continue;
    if (ts.isPropertyAssignment(property)) found = { kind: "value", expr: property.initializer };
    else if (ts.isShorthandPropertyAssignment(property)) found = { kind: "value", expr: property.name };
    else return UNKNOWN; // accessor / method: not a plain stored value
  }
  return found;
}

type Pattern =
  | ts.ArrayLiteralExpression
  | ts.ObjectLiteralExpression
  | ts.ArrayBindingPattern
  | ts.ObjectBindingPattern;

function isPattern(node: ts.Node): node is Pattern {
  return (
    ts.isArrayLiteralExpression(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayBindingPattern(node) ||
    ts.isObjectBindingPattern(node)
  );
}

/** Record `node` receiving `source`, plus an optional default. */
function pushTarget(
  out: IdentifierWrite[],
  node: ts.Expression | ts.BindingName,
  source: WriteSource,
  defaultValue?: ts.Expression,
): void {
  const target = ts.isArrayBindingPattern(node) || ts.isObjectBindingPattern(node) ? node : skipOuterExpressions(node);
  if (ts.isIdentifier(target)) {
    out.push({ ...source, target });
    if (defaultValue) out.push({ kind: "value", expr: defaultValue, target });
  } else if (isPattern(target)) {
    // A nested pattern destructures its source element — only a literal one
    // names its parts — and, when that is undefined, its default.
    collectPatternWrites(out, target, source.kind === "value" ? source.expr : undefined);
    if (defaultValue) collectPatternWrites(out, target, defaultValue);
  }
}

/** An assignment-pattern slot: `target` or `target = default`. */
function pushDefaultedTarget(out: IdentifierWrite[], slot: ts.Expression, source: WriteSource): void {
  if (ts.isBinaryExpression(slot) && slot.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    pushTarget(out, slot.left, source, slot.right);
  } else {
    pushTarget(out, slot, source);
  }
}

/** Identifier targets of an assignment or binding pattern, each with what it receives from `source`. */
function collectPatternWrites(out: IdentifierWrite[], pattern: Pattern, source: ts.Expression | undefined): void {
  const from = source && skipOuterExpressions(source);
  if (ts.isObjectLiteralExpression(pattern)) {
    for (const property of pattern.properties) {
      if (ts.isSpreadAssignment(property)) {
        pushTarget(out, property.expression, REST);
      } else if (ts.isShorthandPropertyAssignment(property)) {
        pushTarget(out, property.name, propertySource(from, property.name), property.objectAssignmentInitializer);
      } else if (ts.isPropertyAssignment(property)) {
        pushDefaultedTarget(out, property.initializer, propertySource(from, property.name));
      }
    }
  } else if (ts.isObjectBindingPattern(pattern)) {
    for (const element of pattern.elements) {
      const received = element.dotDotDotToken ? REST : propertySource(from, element.propertyName ?? element.name);
      pushTarget(out, element.name, received, element.initializer);
    }
  } else {
    for (let index = 0; index < pattern.elements.length; index++) {
      const element: ts.Expression | ts.ArrayBindingElement = pattern.elements[index]!;
      if (ts.isOmittedExpression(element)) continue;
      if (ts.isBindingElement(element)) {
        const received = element.dotDotDotToken ? REST : arrayElementSource(from, index);
        pushTarget(out, element.name, received, element.initializer);
      } else if (ts.isSpreadElement(element)) {
        pushTarget(out, element.expression, REST);
      } else {
        pushDefaultedTarget(out, element, arrayElementSource(from, index));
      }
    }
  }
}

function assignmentWrites(node: ts.BinaryExpression): readonly IdentifierWrite[] {
  const operator = node.operatorToken.kind;
  const left = skipOuterExpressions(node.left);
  if (ts.isIdentifier(left)) {
    if (storesRightOperand(operator)) {
      return [{ kind: "value", expr: node.right, target: left }];
    }
    if (operator === ts.SyntaxKind.PlusEqualsToken) return [{ kind: "value", expr: node, target: left }];
    return NUMERIC_COMPOUND_ASSIGNMENTS.has(operator) ? [{ kind: "numeric", target: left }] : NO_WRITES;
  }
  if (operator !== ts.SyntaxKind.EqualsToken || !isPattern(left)) return NO_WRITES;
  const out: IdentifierWrite[] = [];
  collectPatternWrites(out, left, node.right);
  return out;
}

/** The identifier on the left of an assignment, including a parenthesized one (§13.15.1: `(x) = 1` assigns to `x`). */
export function assignedIdentifier(node: ts.BinaryExpression): ts.Identifier | undefined {
  const left = skipOuterExpressions(node.left);
  return ts.isIdentifier(left) ? left : undefined;
}

/** Binding written by an update, including a parenthesized identifier. */
export function updatedIdentifier(
  node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
): ts.Identifier | undefined {
  if (node.operator !== ts.SyntaxKind.PlusPlusToken && node.operator !== ts.SyntaxKind.MinusMinusToken)
    return undefined;
  const operand = skipOuterExpressions(node.operand);
  return ts.isIdentifier(operand) ? operand : undefined;
}

/** The name that `node` makes greater by one: `i++`, `++i`, `i += 1` or `i = i + 1`. */
export function incrementedByOne(node: ts.Expression): ts.Identifier | undefined {
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
    return node.operator === ts.SyntaxKind.PlusPlusToken ? updatedIdentifier(node) : undefined;
  if (!ts.isBinaryExpression(node) || !ts.isIdentifier(node.left)) return undefined;
  const { left: name, operatorToken, right } = node;
  if (operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) return isOne(right) ? name : undefined;
  const addsOne =
    operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isBinaryExpression(right) &&
    right.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    ts.isIdentifier(right.left) &&
    right.left.text === name.text &&
    isOne(right.right);
  return addsOne ? name : undefined;
}

function isOne(node: ts.Expression): boolean {
  return ts.isNumericLiteral(node) && Number(node.text) === 1;
}

/** The name and the value of `var x = v` or `x = v`, no pattern's. */
export function namedValue(node: ts.Node): readonly [name: ts.Identifier, value: ts.Expression] | undefined {
  const [target, value] = ts.isVariableDeclaration(node)
    ? [node.name, node.initializer]
    : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ? [node.left, node.right]
      : [];
  return target && value && ts.isIdentifier(target) ? [target, value] : undefined;
}

/** The identifier an assignment of any operator or an update writes, no pattern's: `x = 1`, `(x) ??= 1`, `x++`. */
export function directlyWrittenIdentifier(node: ts.Node): ts.Identifier | undefined {
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return updatedIdentifier(node);
  if (!ts.isBinaryExpression(node)) return undefined;
  return isAssignmentOperator(node.operatorToken.kind) ? assignedIdentifier(node) : undefined;
}

function updateWrites(node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): readonly IdentifierWrite[] {
  const target = updatedIdentifier(node);
  return target ? [{ kind: "numeric", target }] : NO_WRITES;
}

/** Each iteration stores a key (for-in) or an element (for-of) into the head's binding(s). */
function loopHeadWrites(node: ts.ForInStatement | ts.ForOfStatement): readonly IdentifierWrite[] {
  const source: WriteSource = ts.isForInStatement(node) ? KEY : { kind: "element", iterable: node.expression };
  const out: IdentifierWrite[] = [];
  const head = node.initializer;
  if (ts.isVariableDeclarationList(head)) {
    for (const declaration of head.declarations) pushTarget(out, declaration.name, source);
  } else {
    pushTarget(out, head, source);
  }
  return out;
}

/**
 * A `var` declarator with an initializer stores into its binding(s). When the
 * name is already declared (`var v = 1; … var v = 2;`, or a parameter
 * re-declared by `var`) that is a plain write to the existing binding, so a
 * scan that knows a binding's own declaration counts every OTHER declarator.
 * `let`/`const` declarators initialise a fresh binding and never write one.
 */
function varDeclaratorWrites(node: ts.VariableDeclaration): readonly IdentifierWrite[] {
  const list = node.parent;
  if (!node.initializer || !ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.BlockScoped) !== 0) {
    return NO_WRITES;
  }
  const out: IdentifierWrite[] = [];
  pushTarget(out, node.name, { kind: "value", expr: node.initializer });
  return out;
}

/**
 * The identifier stores `node` itself performs — assignment (plain, logical,
 * compound, destructuring), `++`/`--`, a for-in/for-of head and a `var`
 * declarator with an initializer. Children are not visited: callers drive
 * their own walk. `updates: false` leaves `++`/`--` out for a caller that owns
 * them elsewhere.
 */
export function identifierWritesOf(
  node: ts.Node,
  options: { readonly updates?: boolean } = {},
): readonly IdentifierWrite[] {
  if (ts.isBinaryExpression(node)) return assignmentWrites(node);
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    return options.updates === false ? NO_WRITES : updateWrites(node);
  }
  if (ts.isForInStatement(node) || ts.isForOfStatement(node)) return loopHeadWrites(node);
  if (ts.isVariableDeclaration(node)) return varDeclaratorWrites(node);
  return NO_WRITES;
}

/**
 * The node whose stores `node` may be a target of: the first assignment,
 * update or for-in/for-of head reached by climbing through destructuring
 * containers (array/object literal, spread, shorthand, property value) and
 * transparent wrappers. Never a member receiver, a computed key or a default.
 */
function writeRootOf(node: ts.Expression): ts.Node | undefined {
  let target: ts.Node = node;
  for (;;) {
    const parent = target.parent;
    if (!parent) return undefined;
    if (
      ts.isBinaryExpression(parent) ||
      ts.isPrefixUnaryExpression(parent) ||
      ts.isPostfixUnaryExpression(parent) ||
      ts.isForOfStatement(parent) ||
      ts.isForInStatement(parent)
    ) {
      return parent;
    }
    if (
      (ts.isParenthesizedExpression(parent) && parent.expression === target) ||
      (ts.isAsExpression(parent) && parent.expression === target) ||
      (ts.isSatisfiesExpression(parent) && parent.expression === target) ||
      (ts.isNonNullExpression(parent) && parent.expression === target) ||
      (ts.isTypeAssertionExpression(parent) && parent.expression === target) ||
      (ts.isSpreadElement(parent) && parent.expression === target) ||
      (ts.isSpreadAssignment(parent) && parent.expression === target) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === target) ||
      (ts.isShorthandPropertyAssignment(parent) && parent.name === target) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent)
    ) {
      target = parent;
      continue;
    }
    return undefined;
  }
}

/** Whether code under `node` stores into an identifier `name`, whichever binding that is, apart from `declared`. */
export const isStoredInto = (node: ts.Node, name: string, declared?: ts.Node): boolean =>
  identifierWritesOf(node).some(({ target }) => target.text === name && target !== declared) ||
  ts.forEachChild(node, (child) => isStoredInto(child, name, declared)) === true;

/**
 * True when `target` — any expression, a member access included — is stored
 * into: the left side of an assignment (plain, compound, logical), possibly
 * inside a destructuring pattern, a `++`/`--` operand, or a for-in/for-of head.
 */
export function isStoreTarget(target: ts.Expression): boolean {
  return storingRootOf(target) !== undefined;
}

/** `delete expr`. */
export function isDeleteOperand(expr: ts.Expression): boolean {
  return ts.isDeleteExpression(outermostParenthesized(expr).parent);
}

/** True when `target` is stored into and its old value is not read: not a compound or logical assignment, nor `++`. */
export function isStoreOnlyTarget(target: ts.Expression): boolean {
  const root = storingRootOf(target);
  if (root === undefined || ts.isPrefixUnaryExpression(root) || ts.isPostfixUnaryExpression(root)) return false;
  return !ts.isBinaryExpression(root) || root.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}

/** `target = v`: a plain assignment, not compound, logical or destructuring. */
export function isPlainAssignmentTarget(target: ts.Expression): boolean {
  const user = outermostParenthesized(target).parent;
  return (
    ts.isBinaryExpression(user) &&
    user.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    user.left === outermostParenthesized(target)
  );
}

/**
 * True when `target` is the left side of `||=`, `&&=` or `??=`: a store target whose old value is also the
 * expression's value when the assignment does not store. For `&&=` that old value is a falsy one, so a reader that
 * treats the target as a read over-counts harmlessly: a writer function is always truthy, and `&&=` never returns it.
 */
export function isLogicalAssignmentTarget(target: ts.Expression): boolean {
  const root = storingRootOf(target);
  return root !== undefined && ts.isBinaryExpression(root) && LOGICAL_ASSIGNMENTS.has(root.operatorToken.kind);
}

/** The assignment, update or for-in/for-of head that stores into `target` ({@link isStoreTarget}), if any. */
function storingRootOf(target: ts.Expression): ts.Node | undefined {
  const root = writeRootOf(target);
  if (root === undefined) return undefined;
  let side: ts.Node = target;
  while (side.parent !== root) side = side.parent;
  if (ts.isBinaryExpression(root)) {
    return side === root.left && isAssignmentOperator(root.operatorToken.kind) ? root : undefined;
  }
  if (ts.isPrefixUnaryExpression(root) || ts.isPostfixUnaryExpression(root)) {
    const stores = root.operator === ts.SyntaxKind.PlusPlusToken || root.operator === ts.SyntaxKind.MinusMinusToken;
    return stores ? root : undefined;
  }
  return side === (root as ts.ForInStatement | ts.ForOfStatement).initializer ? root : undefined;
}

/** The value an assignment `x op= e` stores in `x`: `e` through a chain of `=`, `e` for a logical assignment. */
export function assignedValue(assignment: ts.BinaryExpression): ts.Expression {
  switch (assignment.operatorToken.kind) {
    case ts.SyntaxKind.EqualsToken: {
      const right = skipOuterExpressions(assignment.right);
      return ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? assignedValue(right)
        : assignment.right;
    }
    case ts.SyntaxKind.BarBarEqualsToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      return assignment.right;
    default:
      return assignment;
  }
}

/** The value an assignment, `++` or `--` stores in `target` itself, no part of a pattern. */
export function storedValue(target: ts.Expression): ts.Expression | undefined {
  const use = outermostParenthesized(target);
  const store = use.parent;
  if (ts.isBinaryExpression(store))
    return store.left === use && isAssignmentOperator(store.operatorToken.kind) ? assignedValue(store) : undefined;
  return ts.isPrefixUnaryExpression(store) || ts.isPostfixUnaryExpression(store) ? store : undefined;
}

/** True when `identifier` is a target {@link identifierWritesOf} reports — a `var` declarator's own name excluded. */
export function isLexicalBindingWrite(identifier: ts.Identifier): boolean {
  const root = writeRootOf(identifier);
  return root !== undefined && identifierWritesOf(root).some((write) => write.target === identifier);
}

/** The binding identifiers a `var` declarator with an initializer assigns; empty for any other node. */
export function varDeclaratorWrittenNames(node: ts.Node): ts.Identifier[] {
  if (!ts.isVariableDeclaration(node)) return [];
  return [...new Set(identifierWritesOf(node).map((write) => write.target))];
}

/**
 * True when this identifier occurrence is an ASSIGNMENT TARGET in any spelling.
 *
 * (#5195 r3 review round 2, F1) The first cut recognised only
 * `BinaryExpression.left` and a `++`/`--` operand, so every destructuring and
 * loop-head spelling of a write read as "never written":
 * `for (X of [Base]) {}`, `[X] = [Base]`, `({X} = o)`, `({q: X} = o)`,
 * `(X) = Base`, `[a, ...X] = o`, `({...X} = o)`. A heritage bound that way was
 * "proven" a non-constructor and threw on a working program.
 *
 * So the target test walks UP through every wrapper a destructuring pattern can
 * put between the identifier and the assignment — parentheses, array/object
 * literal patterns, spreads, shorthand and keyed property assignments — and
 * then asks whether the thing it arrived at sits in a write position.
 */
export function occurrenceIsWriteTarget(id: ts.Node, bindingElementsAreWrites = true): boolean {
  let current: ts.Node = id;
  let parent: ts.Node | undefined = current.parent;
  while (parent !== undefined) {
    if (ts.isParenthesizedExpression(parent)) {
      current = parent;
      parent = current.parent;
      continue;
    }
    if (ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent)) {
      current = parent;
      parent = current.parent;
      continue;
    }
    if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) {
      current = parent;
      parent = current.parent;
      continue;
    }
    if (ts.isShorthandPropertyAssignment(parent) || ts.isPropertyAssignment(parent)) {
      // `({X} = o)` / `({q: X} = o)` — and, conservatively, the read spellings
      // `({X})` / `({q: X})` too, which only costs a decline.
      current = parent;
      parent = current.parent;
      continue;
    }
    // A binding element (`var {X = d} = o`) is a declaration site, handled by
    // the binding count. Binding scans conservatively include the whole shape;
    // a member access inside its default initializer is only a read.
    if (ts.isBindingElement(parent)) return bindingElementsAreWrites;
    break;
  }
  if (parent === undefined) return false;
  if (ts.isBinaryExpression(parent) && parent.left === current && isAssignmentOperator(parent.operatorToken.kind)) {
    return true;
  }
  if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === current) return true;
  if (
    (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return true;
  }
  if (ts.isDeleteExpression(parent)) return true;
  return false;
}

/**
 * True when `name` has EXACTLY ONE binding site in this file — `declaration` —
 * and is never assigned to. Only then does the declaration's initializer prove
 * anything about the value the heritage clause reads.
 *
 * Deliberately whole-file and name-based rather than scope-aware: a same-named
 * binding or write anywhere in the module makes this answer false, which
 * DECLINES the check. Over-declining costs a row; under-declining throws on a
 * working program (`let X = () => {}; X = A; class D extends X {}`).
 *
 * A file containing `eval` or a `with` statement declines outright: either can
 * rebind the name in a way no source scan can see. (#7335) Moved here from
 * `codegen/class-heritage-check.ts` so the IR asks the same question.
 */
export function bindingIsUniqueAndNeverWritten(id: ts.Identifier, declaration: ts.Declaration): boolean {
  const name = id.text;
  let bindings = 0;
  let ownBinding = false;
  let written = false;
  const visit = (node: ts.Node): void => {
    if (written) return;
    if (ts.isWithStatement(node)) {
      written = true;
      return;
    }
    if (ts.isIdentifier(node)) {
      if (node.text === "eval") {
        written = true;
        return;
      }
      if (node.text === name) {
        const parent: ts.Node | undefined = node.parent;
        if (parent !== undefined) {
          const isBindingSite = isBindingSiteName(node);
          const isPropertyName =
            (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
            (ts.isPropertyAssignment(parent) && parent.name === node) ||
            (ts.isQualifiedName(parent) && parent.right === node);
          if (isBindingSite) {
            bindings += 1;
            if (parent === declaration) ownBinding = true;
          } else if (!isPropertyName && occurrenceIsWriteTarget(node)) {
            written = true;
            return;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(id.getSourceFile());
  return !written && bindings === 1 && ownBinding;
}

/** `o` where a JS member write on it (`o.p = v`, `o[k] = v`) declares a property, which the checker counts. */
function isMemberWriteDeclaration(candidate: ts.Node): boolean {
  const parent = candidate.parent;
  return (
    ts.isIdentifier(candidate) &&
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    parent.expression === candidate
  );
}

/**
 * `o` in a JS property declaration on it, which the checker counts as a declaration of the binding:
 * `o.p = v`, `o[k] = v`, `Object.defineProperty(o, …)` (#7106 lever S).
 */
export function isJsPropertyDeclarationTarget(candidate: ts.Declaration): boolean {
  const parent = candidate.parent;
  if (ts.isIdentifier(candidate) && ts.isCallExpression(parent)) return parent.arguments[0] === candidate;
  return isMemberWriteDeclaration(candidate);
}

/**
 * Whether only JS property declarations made `symbol`: nothing binds the name. The checker gives one to an undeclared
 * `x` in `x.k = v`, and (#9033) to `k` where the program writes `globalThis.k = v` or defines the key there. A
 * declaration file's `k` (`window`) binds nothing either.
 */
export const isExpandoSymbol = ({ declarations }: ts.Symbol): boolean =>
  declarations?.length
    ? declarations.every(
        (declaration) =>
          isJsPropertyDeclarationTarget(declaration) ||
          ts.isPropertyAccessExpression(declaration) ||
          ts.isElementAccessExpression(declaration) ||
          ts.isCallExpression(declaration) ||
          declaration.getSourceFile().isDeclarationFile,
      )
    : false;
