// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { hasPrivateFunctions } from "../../shared/script-global-names.js";
import { ts } from "../../ts-api.js";
import { namesBeforeScript, resolvesToSourceBinding } from "./ast-scope.js";
import { proveTriviaShape } from "./ascii-trivia-shape.js";
import { singleStatement, thisRead } from "./property-patterns.js";
import type { ScanCursor } from "../strings/typed-scan.js";
import { hasDynamicScope, isBindingSiteName, identifierWritesOf, stripParens } from "../../shared/binding-writes.js";

export interface PrefixPlan {
  readonly position: string;
  readonly input: string;
  readonly forward: string;
  readonly forwardSource: string;
  readonly reader: string;
  readonly readerSource: string;
  readonly bitmap: readonly number[];
  readonly exit: readonly number[];
  readonly predicate: string;
  readonly passiveArguments: readonly string[];
  readonly lastFlag?: string;
  readonly cursor: ScanCursor;
}

const CHAR_CODE_AT = "String.prototype.charCodeAt";
/** The callee of every `….charCodeAt(…)` in `node`, which must be the built-in function. */
function charCodeCallees(node: ts.Node): (readonly [ts.Expression, string])[] {
  const found: (readonly [ts.Expression, string])[] = [];
  const visit = (each: ts.Node): void => {
    if (
      ts.isCallExpression(each) &&
      ts.isPropertyAccessExpression(each.expression) &&
      each.expression.name.text === "charCodeAt"
    )
      found.push([each.expression, CHAR_CODE_AT]);
    ts.forEachChild(each, visit);
  };
  visit(node);
  return found;
}
/** `this.pos` and `this.input` of a comparison that `cursorFields` accepts. */
function cursorNodes(comparison: ts.Expression): Pick<ScanCursor, "position" | "input"> {
  const { left, right } = stripParens(comparison) as ts.BinaryExpression;
  return { position: stripParens(left), input: stripParens((right as ts.PropertyAccessExpression).expression) };
}

const thisMember = (expression: ts.Expression) => thisRead(expression, "read");
const identifier = (expression: ts.Expression, name: string) => {
  const node = stripParens(expression);
  return ts.isIdentifier(node) && node.text === name;
};

function expressionOf(stmt: ts.Statement | undefined): ts.Expression | undefined {
  if (!stmt) return;
  const statement = singleStatement(stmt);
  return statement && ts.isExpressionStatement(statement) ? stripParens(statement.expression) : undefined;
}

/** A tiny closed evaluator. Its unknown state never authorizes skipping source evaluation. */
function evaluate(expression: ts.Expression, argument: string, value: number): number | boolean | undefined {
  const node = stripParens(expression);
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (identifier(node, argument)) return value;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isConditionalExpression(node)) {
    const condition = evaluate(node.condition, argument, value);
    if (typeof condition === "boolean") return evaluate(condition ? node.whenTrue : node.whenFalse, argument, value);
  }
  if (!ts.isBinaryExpression(node)) return;
  const op = node.operatorToken.kind;
  const a = evaluate(node.left, argument, value);
  if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
    if (typeof a !== "boolean") return;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken ? !a : a) return a;
    const b = evaluate(node.right, argument, value);
    return typeof b === "boolean" ? b : undefined;
  }
  const b = evaluate(node.right, argument, value);
  if (typeof a !== "number" || typeof b !== "number") return;
  switch (op) {
    case ts.SyntaxKind.LessThanToken:
      return a < b;
    case ts.SyntaxKind.LessThanEqualsToken:
      return a <= b;
    case ts.SyntaxKind.GreaterThanToken:
      return a > b;
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return a >= b;
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
      return a === b;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return a !== b;
  }
}

function predicateResult(body: ts.Block, argument: string, char: number): boolean | undefined {
  for (const statement of body.statements) {
    let candidate: ts.Statement | undefined = statement;
    if (ts.isIfStatement(statement) && !statement.elseStatement) {
      const test = evaluate(statement.expression, argument, char);
      if (test === false) continue;
      if (test !== true) return;
      candidate = singleStatement(statement.thenStatement);
    }
    if (!candidate || !ts.isReturnStatement(candidate) || !candidate.expression) return;
    const result = evaluate(candidate.expression, argument, char);
    return typeof result === "boolean" ? result : undefined;
  }
}

function fixedParameters(fn: ts.FunctionDeclaration | ts.FunctionExpression): boolean {
  if (
    fn.asteriskToken ||
    fn.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) ||
    !fn.parameters.every((param) => ts.isIdentifier(param.name) && !param.initializer && !param.dotDotDotToken)
  )
    return false;
  const names = new Set(fn.parameters.map(({ name }) => (name as ts.Identifier).text));
  if (names.size !== fn.parameters.length) return false;
  const redeclares = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && names.has(node.text) && isBindingSiteName(node)) ||
    ts.forEachChild(node, redeclares) === true;
  return !!fn.body && !redeclares(fn.body);
}

function localInitializer(stmt: ts.Statement): { name: string; value: ts.Expression } | undefined {
  if (
    !ts.isVariableStatement(stmt) ||
    (stmt.declarationList.flags & ts.NodeFlags.Using) !== 0 ||
    stmt.declarationList.declarations.length !== 1
  )
    return;
  const declaration = stmt.declarationList.declarations[0]!;
  if (ts.isIdentifier(declaration.name) && declaration.initializer)
    return {
      name: declaration.name.text,
      value: stripParens(declaration.initializer),
    };
}

function charCodeArgument(expression: ts.Expression, input: string): ts.Expression | undefined {
  const node = stripParens(expression);
  if (
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    node.arguments.length === 1 &&
    ts.isPropertyAccessExpression(node.expression) &&
    !node.expression.questionDotToken &&
    node.expression.name.text === "charCodeAt" &&
    thisMember(node.expression.expression) === input
  )
    return node.arguments[0];
}

function charCodeRead(expression: ts.Expression, input: string, parameter: string): boolean {
  const index = charCodeArgument(expression, input);
  return !!index && identifier(index, parameter);
}

function asciiReader(fn: ts.FunctionExpression, input: string): boolean {
  if (!fixedParameters(fn) || fn.parameters.length !== 1) return false;
  const parameter = (fn.parameters[0]!.name as ts.Identifier).text;
  const [first, second] = fn.body.statements;
  if (!first) return false;
  if (fn.body.statements.length === 1 && ts.isReturnStatement(first) && first.expression)
    return charCodeRead(first.expression, input, parameter);
  const read = localInitializer(first);
  if (
    !read ||
    read.name === parameter ||
    !charCodeRead(read.value, input, parameter) ||
    !second ||
    !ts.isIfStatement(second) ||
    second.elseStatement
  )
    return false;
  const early = singleStatement(second.thenStatement);
  return (
    !!early &&
    ts.isReturnStatement(early) &&
    !!early.expression &&
    identifier(early.expression, read.name) &&
    Array.from({ length: 128 }, (_, char) => char).every(
      (char) => evaluate(second.expression, read.name, char) === true,
    )
  );
}

const moduleFacts = new WeakMap<
  ts.SourceFile,
  {
    readonly predicates: ReadonlyMap<string, ts.FunctionDeclaration | undefined>;
    readonly methods: ReadonlyMap<string, ts.FunctionExpression | undefined>;
    readonly writes: ReadonlySet<string>;
    readonly mentionsEval: boolean;
  }
>();
function facts(source: ts.SourceFile) {
  const existing = moduleFacts.get(source);
  if (existing) return existing;
  const predicates = new Map<string, ts.FunctionDeclaration | undefined>();
  const methods = new Map<string, ts.FunctionExpression | undefined>();
  const writes = new Set<string>();
  let mentionsEval = false;
  for (const stmt of source.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const name = stmt.name.text;
      predicates.set(name, predicates.has(name) ? undefined : stmt);
    }
    const expr = expressionOf(stmt);
    if (
      expr &&
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(expr.left)
    ) {
      const key = expr.left.name.text;
      const value = stripParens(expr.right);
      if (ts.isFunctionExpression(value)) methods.set(key, methods.has(key) ? undefined : value);
    }
  }
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "eval") mentionsEval = true;
    for (const write of identifierWritesOf(node)) writes.add(write.target.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const result = { predicates, methods, writes, mentionsEval };
  moduleFacts.set(source, result);
  return result;
}

/** Limit moved reads/writes to function-local vars whose bindings already exist at loop entry. */
function loopLocals(loop: ts.WhileStatement): ReadonlySet<string> | undefined {
  const block = loop.parent;
  if (
    !ts.isBlock(block) ||
    !ts.isFunctionLike(block.parent) ||
    !("body" in block.parent) ||
    block.parent.body !== block
  )
    return;
  const localNames = new Set<string>();
  for (const statement of block.statements) {
    if (statement === loop) break;
    if (!ts.isVariableStatement(statement) || statement.declarationList.flags & ts.NodeFlags.BlockScoped) continue;
    for (const { name } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name)) localNames.add(name.text);
    }
  }
  return localNames;
}

/** Skipping assignments is observable if another statement or a captured binding can read them. */
function hasOtherUse(loop: ts.WhileStatement | ts.ForStatement, name: string): boolean {
  const mentions = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name) || ts.forEachChild(node, mentions) === true;
  const visit = (node: ts.Node): boolean =>
    node === loop ? false : (ts.isIdentifier(node) && node.text === name) || ts.forEachChild(node, visit) === true;
  const captures = (node: ts.Node): boolean =>
    ts.isFunctionLike(node) ? mentions(node) : ts.forEachChild(node, captures) === true;
  return visit(loop.parent.parent) || captures(loop);
}

/** Recognize a branch whose only observable action is leaving this loop. */
function isPlainLoopExit(statement: ts.Statement | undefined, character: string, value: number): boolean {
  const stmt = statement && singleStatement(statement);
  if (!stmt) return false;
  if (ts.isBreakStatement(stmt)) return stmt.label === undefined;
  if (!ts.isIfStatement(stmt)) return false;
  const test = evaluate(stmt.expression, character, value);
  return typeof test === "boolean" && isPlainLoopExit(test ? stmt.thenStatement : stmt.elseStatement, character, value);
}

function cursorFields(
  expression: ts.Expression,
  comparison: ts.SyntaxKind.LessThanToken | ts.SyntaxKind.GreaterThanEqualsToken,
) {
  const condition = stripParens(expression);
  if (
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== comparison ||
    !ts.isPropertyAccessExpression(condition.right) ||
    !ts.isIdentifier(condition.right.name) ||
    condition.right.questionDotToken ||
    condition.right.name.text !== "length"
  )
    return;
  const position = thisMember(condition.left),
    input = thisMember(condition.right.expression);
  return position && input && position !== input ? { position, input } : undefined;
}

function isClosedJsFile(source: ts.SourceFile) {
  return (
    /\.[cm]?js$/i.test(source.fileName) &&
    hasPrivateFunctions(source) &&
    !hasDynamicScope(source) &&
    !facts(source).mentionsEval
  );
}

interface TokenClassifier {
  readonly options: string;
  readonly version: string;
  readonly wordMethod: ts.PropertyAccessExpression;
  readonly otherMethod: ts.PropertyAccessExpression;
  readonly words: readonly number[];
}

function closedCursor(source: ts.SourceFile, forward: string, position: string, input: string) {
  const { methods } = facts(source);
  const forwarder = methods.get(forward);
  if (
    !forwarder ||
    !fixedParameters(forwarder) ||
    forwarder.parameters.length ||
    forwarder.body.statements.length !== 1
  )
    return;
  const ret = forwarder.body.statements[0]!;
  if (!ts.isReturnStatement(ret) || !ret.expression) return;
  const next = stripParens(ret.expression);
  if (
    !ts.isCallExpression(next) ||
    next.questionDotToken ||
    next.arguments.length !== 1 ||
    thisMember(next.arguments[0]!) !== position
  )
    return;
  const reader = thisMember(next.expression);
  const leaf = reader && methods.get(reader);
  if (!reader || !leaf || !asciiReader(leaf, input)) return;
  const forwardSource = sourceMethodIdentity(forwarder);
  const readerSource = sourceMethodIdentity(leaf);
  if (!forwardSource || !readerSource || [input, position, forward, reader].includes("length")) return;
  const runs: (readonly [ts.Expression, ts.Node | string])[] = [[next.expression, leaf], ...charCodeCallees(leaf)];
  return { position, input, forward, reader, forwardSource, readerSource, forwarder, runs };
}

function returnedMember(stmt: ts.Statement, parameter?: string): ts.PropertyAccessExpression | undefined {
  const branch = singleStatement(stmt);
  if (!branch || !ts.isReturnStatement(branch) || !branch.expression) return;
  const call = stripParens(branch.expression);
  if (!ts.isCallExpression(call) || call.questionDotToken) return;
  if (
    parameter === undefined
      ? call.arguments.length !== 0
      : call.arguments.length !== 1 || !identifier(call.arguments[0]!, parameter)
  )
    return;
  if (ts.isPropertyAccessExpression(call.expression) && thisMember(call.expression)) return call.expression;
}

function versionFields(expression: ts.Expression) {
  const comparison = stripParens(expression);
  if (
    !ts.isBinaryExpression(comparison) ||
    comparison.operatorToken.kind !== ts.SyntaxKind.GreaterThanEqualsToken ||
    !ts.isNumericLiteral(comparison.right)
  )
    return;
  const access = stripParens(comparison.left);
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken || !ts.isIdentifier(access.name)) return;
  const options = thisMember(access.expression);
  if (options) return { options, version: access.name.text };
}

function tokenClassifier(
  dispatch: ts.FunctionExpression,
  source: ReturnType<typeof facts>,
): TokenClassifier | undefined {
  if (!fixedParameters(dispatch) || dispatch.parameters.length !== 1 || dispatch.body.statements.length !== 2) return;
  const parameter = (dispatch.parameters[0]!.name as ts.Identifier).text;
  const [branch, other] = dispatch.body.statements;
  if (!branch || !other || !ts.isIfStatement(branch) || branch.elseStatement) return;
  const condition = stripParens(branch.expression);
  if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== ts.SyntaxKind.BarBarToken) return;
  const test = stripParens(condition.left);
  const marker = stripParens(condition.right);
  if (
    !ts.isCallExpression(test) ||
    test.questionDotToken ||
    !ts.isIdentifier(test.expression) ||
    test.arguments.length !== 2 ||
    !identifier(test.arguments[0]!, parameter) ||
    !ts.isBinaryExpression(marker) ||
    marker.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !identifier(marker.left, parameter) ||
    !ts.isNumericLiteral(marker.right)
  )
    return;
  const classifier = test.expression.text;
  const predicate = source.predicates.get(classifier);
  const fields = versionFields(test.arguments[1]!);
  const wordMethod = returnedMember(branch.thenStatement);
  const otherMethod = returnedMember(other, parameter);
  if (
    !fields ||
    !wordMethod ||
    !otherMethod ||
    !predicate?.body ||
    !fixedParameters(predicate) ||
    predicate.parameters.length < 1 ||
    classifier === parameter ||
    classifier === dispatch.name?.text ||
    source.writes.has(classifier)
  )
    return;
  const escapeCode = Number(marker.right.text);
  const first = (predicate.parameters[0]!.name as ts.Identifier).text;
  const words = [0, 0, 0, 0];
  for (let char = 0; char < 128; char++) {
    // The ASCII predicate must be independent of the version argument.
    const accepted = predicateResult(predicate.body, first, char);
    if (accepted === undefined) return;
    if (accepted || char === escapeCode) words[char >>> 5]! |= 1 << (char & 31);
  }
  return { ...fields, wordMethod, otherMethod, words };
}
export interface AsciiTokenRegion extends TokenClassifier, NonNullable<ReturnType<typeof closedCursor>> {
  readonly first: ts.Statement;
  readonly context: ts.Identifier;
  readonly save: string;
  readonly locations: string;
  readonly override: string;
  readonly dispatch: string;
  readonly dispatchSource: string;
  readonly punctuation?: AsciiPunctuation;
  readonly skip?: {
    readonly method: string;
    readonly source: string;
    readonly preserve: string;
    readonly consume: readonly number[];
    readonly exit: readonly number[];
  };
}

function propertyOf(expression: ts.Expression) {
  const prop = stripParens(expression);
  if (ts.isPropertyAccessExpression(prop) && ts.isIdentifier(prop.name) && !prop.questionDotToken) return prop;
}

function tailRoute(branch: ts.Statement) {
  if (!ts.isIfStatement(branch) || !branch.elseStatement) return;
  const override = propertyOf(branch.expression);
  const outer = expressionOf(branch.elseStatement);
  if (
    !override ||
    !ts.isIdentifier(override.expression) ||
    !outer ||
    !ts.isCallExpression(outer) ||
    outer.questionDotToken ||
    outer.arguments.length !== 1
  )
    return;
  const nested = stripParens(outer.arguments[0]!);
  if (!ts.isCallExpression(nested) || nested.questionDotToken || nested.arguments.length) return;
  const dispatch = thisMember(outer.expression);
  const forward = thisMember(nested.expression);
  if (dispatch && forward) return { dispatch, forward, override, context: override.expression };
}

function tokenState(save: ts.Statement, locate: ts.Statement, eof: ts.Statement) {
  const assignment = expressionOf(save);
  if (!assignment || !ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
    return;
  const start = thisMember(assignment.left);
  const position = thisMember(assignment.right);
  if (
    !start ||
    !position ||
    !ts.isIfStatement(locate) ||
    locate.elseStatement ||
    !ts.isIfStatement(eof) ||
    eof.elseStatement
  )
    return;
  const locations = propertyOf(locate.expression);
  const boundary = cursorFields(eof.expression, ts.SyntaxKind.GreaterThanEqualsToken);
  if (locations && boundary?.position === position) return { ...boundary, start, locations };
}

interface LookaheadState {
  readonly position: string;
  readonly input: string;
  readonly start: string;
  readonly options: string;
  readonly version: string;
}
interface PunctuationPreview {
  readonly code: number;
  readonly method: string;
  readonly source: string;
  readonly accept: readonly number[];
}

/** Evaluate one branch for a known first lookahead unit. Null means a
 * pure but unknown boolean, undefined means an unproved operation.
 * In particular, an unknown && false is false only when both are pure. */
function previewTest(
  expr: ts.Expression,
  fields: LookaheadState,
  reads: Map<string, number>,
  unit: number,
): boolean | null | undefined {
  const test = stripParens(expr);
  if (!ts.isBinaryExpression(test)) return;
  const op = test.operatorToken.kind;
  const and = op === ts.SyntaxKind.AmpersandAmpersandToken;
  if (and || op === ts.SyntaxKind.BarBarToken) {
    const left = previewTest(test.left, fields, reads, unit);
    if (left === undefined || left === !and) return left;
    const right = previewTest(test.right, fields, reads, unit);
    if (right === undefined || right === !and) return right;
    return left === null ? null : right;
  }
  const version = versionFields(test);
  if (version && version.options === fields.options && version.version === fields.version) return null;
  const operand = stripParens(test.left);
  if (!ts.isIdentifier(operand) || !ts.isNumericLiteral(test.right)) return;
  const distance = reads.get(operand.text);
  if (distance === undefined) return;
  const answer = evaluate(test, operand.text, unit);
  if (typeof answer === "boolean") return distance === 1 ? answer : null;
}

/** Fold a bounded, effect-free decision tree to a mask on the unit at
 * cursor + 1. Later character reads are total (including NaN at EOF)
 * under the region's String and charCodeAt proofs. No assumption about
 * their values or about the numeric option enters the mask. */
function previewExit(fn: ts.FunctionExpression, fields: LookaheadState, namespace: string, terminal: string) {
  if (
    fn.parameters.length ||
    !fixedParameters(fn) ||
    hasBindingInside(fn, namespace) ||
    fields.position === fields.version ||
    fields.position === "charCodeAt"
  )
    return;
  const reads = new Map<string, number>();
  // Only top-level simple declarations, with no hoisted or nested shadow.
  const allowed = new Set<ts.Node>();
  for (const stmt of fn.body.statements)
    if (ts.isVariableStatement(stmt)) {
      if (!localInitializer(stmt)) return;
      allowed.add(stmt.declarationList.declarations[0]!.name);
    }
  const shadow = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && isBindingSiteName(node) && !allowed.has(node)) || ts.forEachChild(node, shadow) === true;
  if (shadow(fn.body)) return;
  function route(unit: number, statements: readonly ts.Statement[]): ts.PropertyAccessExpression | undefined {
    for (const [i, statement] of statements.entries()) {
      if (ts.isIfStatement(statement)) {
        const take = previewTest(statement.expression, fields, reads, unit);
        if (typeof take !== "boolean") return;
        const branch = take ? statement.thenStatement : statement.elseStatement;
        if (!branch) continue;
        return route(unit, ts.isBlock(branch) ? branch.statements : [branch]);
      }
      const decl = localInitializer(statement);
      if (decl) {
        const arg = charCodeArgument(decl.value, fields.input);
        if (
          !arg ||
          !ts.isBinaryExpression(arg) ||
          arg.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
          thisMember(arg.left) !== fields.position ||
          !ts.isNumericLiteral(arg.right) ||
          reads.has(decl.name)
        )
          return;
        const distance = Number(arg.right.text);
        if (!Number.isInteger(distance) || distance < 1 || distance > 8) return;
        reads.set(decl.name, distance);
        continue;
      }
      const update = expressionOf(statement);
      if (
        !update ||
        !ts.isPrefixUnaryExpression(update) ||
        update.operator !== ts.SyntaxKind.PlusPlusToken ||
        thisMember(update.operand) !== fields.position ||
        statements.length !== i + 2
      )
        return;
      const exit = tokenContinuation(statements[i + 1]!);
      if (exit?.terminal.name.text === terminal && exit.namespace.text === namespace) return exit.token;
      return;
    }
  }
  const accept = [0, 0, 0, 0];
  let token: ts.PropertyAccessExpression | undefined;
  for (let unit = 0; unit < 128; unit++) {
    reads.clear();
    const exit = route(unit, fn.body.statements);
    if (!exit || ![...reads.values()].includes(1) || (token && exit.name.text !== token.name.text)) continue;
    token = exit;
    accept[unit >>> 5]! |= 1 << (unit & 31);
  }
  if (token) return { token, accept };
}

interface AsciiPunctuation {
  readonly preview?: PunctuationPreview;
  readonly otherSource: string;
  readonly terminal: ts.PropertyAccessExpression;
  readonly keys: readonly { readonly code: number; readonly token: ts.PropertyAccessExpression }[];
  readonly bitmap: readonly number[];
}

function tokenContinuation(statement: ts.Statement) {
  const exit = singleStatement(statement);
  if (!exit || !ts.isReturnStatement(exit) || !exit.expression) return;
  const call = stripParens(exit.expression);
  if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1) return;
  const terminal = propertyOf(call.expression);
  const token = propertyOf(call.arguments[0]!);
  if (!terminal || !thisMember(terminal) || !token || !ts.isIdentifier(token.expression)) return;
  return { terminal, namespace: token.expression, token };
}

/** A nested shadow, including block function declarations and using declarations, invalidates a moved read. */
function hasBindingInside(owner: ts.FunctionExpression, name: string): boolean {
  const visit = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name && isBindingSiteName(node)) || ts.forEachChild(node, visit) === true;
  return visit(owner);
}

/** Match a run of source cases with the same guarded cursor update and live completion. */
function planAsciiPunctuation(
  caller: ts.FunctionExpression,
  other: ts.FunctionExpression | undefined,
  eof: ts.Statement,
  fields: LookaheadState,
  methods: ReturnType<typeof facts>["methods"],
  words: readonly number[],
): AsciiPunctuation | undefined {
  const { position } = fields;
  let preview: PunctuationPreview | undefined;
  const otherSource = other && sourceMethodIdentity(other);
  if (
    !other ||
    !otherSource ||
    !sourceMethodIdentity(caller) ||
    !ts.isIfStatement(eof) ||
    !fixedParameters(other) ||
    other.parameters.length !== 1
  )
    return;
  const finish = tokenContinuation(eof.thenStatement);
  const statement = other.body.statements[0];
  const parameter = other.parameters[0]!.name;
  if (
    !finish ||
    finish.namespace.text === "arguments" ||
    !resolvesToSourceBinding(finish.namespace) ||
    !statement ||
    !ts.isSwitchStatement(statement) ||
    !ts.isIdentifier(parameter) ||
    !identifier(statement.expression, parameter.text) ||
    hasBindingInside(caller, finish.namespace.text) ||
    hasBindingInside(other, finish.namespace.text)
  )
    return;
  const keys: { code: number; token: ts.PropertyAccessExpression }[] = [];
  const bitmap = [0, 0, 0, 0];
  const seen = new Set<number>();
  for (const clause of statement.caseBlock.clauses) {
    if (!ts.isCaseClause(clause)) continue;
    const label = stripParens(clause.expression);
    if (!ts.isNumericLiteral(label)) return;
    const code = Number(label.text);
    if (seen.has(code)) continue;
    seen.add(code);
    if (!Number.isInteger(code) || code < 0 || code >= 128 || words[code >>> 5]! & (1 << (code & 31))) continue;
    if (!preview && clause.statements.length === 1) {
      const target = returnedMember(clause.statements[0]!);
      const method = target?.name.text;
      const fn = method && methods.get(method);
      const source = fn && sourceMethodIdentity(fn);
      if (method && fn && source && method !== fields.start && method !== position) {
        const exit = previewExit(fn, fields, finish.namespace.text, finish.terminal.name.text);
        if (exit) {
          preview = { code, method, source, accept: exit.accept };
          keys.push({ code, token: exit.token });
          bitmap[code >>> 5]! |= 1 << (code & 31);
        }
      }
      continue;
    }
    if (clause.statements.length !== 2) continue;
    const update = expressionOf(clause.statements[0]!);
    const exit = tokenContinuation(clause.statements[1]!);
    if (
      !update ||
      !ts.isPrefixUnaryExpression(update) ||
      update.operator !== ts.SyntaxKind.PlusPlusToken ||
      thisMember(update.operand) !== position ||
      !exit ||
      exit.terminal.name.text !== finish.terminal.name.text ||
      exit.namespace.text !== finish.namespace.text
    )
      continue;
    keys.push({ code, token: exit.token });
    bitmap[code >>> 5]! |= 1 << (code & 31);
  }
  if (keys.length) return { otherSource, terminal: finish.terminal, keys, bitmap, preview };
}

function negatedOperand(expression: ts.Expression) {
  const node = stripParens(expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return node.operand;
}

/** Only bypass a complete method whose admitted iterations have no effect beyond advancing this cursor. */
function planTokenSkip(
  statement: ts.Statement,
  region: AsciiTokenRegion,
  methods: ReturnType<typeof facts>["methods"],
): AsciiTokenRegion["skip"] {
  if (!ts.isIfStatement(statement) || statement.elseStatement) return;
  const condition = stripParens(statement.expression);
  if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== ts.SyntaxKind.BarBarToken) return;
  const left = negatedOperand(condition.left);
  const right = negatedOperand(condition.right);
  const flag = right && propertyOf(right);
  if (!left || !identifier(left, region.context.text) || !flag || !identifier(flag.expression, region.context.text))
    return;
  const call = expressionOf(statement.thenStatement);
  if (!call || !ts.isCallExpression(call) || call.questionDotToken || call.arguments.length) return;
  const method = thisMember(call.expression);
  const fn = method && methods.get(method);
  if (!method || !fn || !fixedParameters(fn) || fn.parameters.length) return;
  const label = singleStatement(fn.body);
  if (!label || !ts.isLabeledStatement(label) || !ts.isWhileStatement(label.statement)) return;
  const source = sourceMethodIdentity(fn);
  if (!source) return;
  // The receiver may itself be the options, context, string prototype or token namespace.
  // Base region checks already separate the cursor and start fields from the other receiver operands.
  const preserve = flag.name.text;
  const aliasesWrite = (key: string) => key === region.position || key === region.save;
  if (
    [
      method,
      preserve,
      region.locations,
      region.override,
      region.version,
      region.wordMethod.name.text,
      region.otherMethod.name.text,
      "length",
      "charCodeAt",
    ].some(aliasesWrite) ||
    (region.punctuation &&
      (aliasesWrite(region.punctuation.terminal.name.text) ||
        region.punctuation.keys.some(({ token }) => aliasesWrite(token.name.text))))
  )
    return;
  // The enclosing probe has already authenticated this own data path as falsy.
  // Reuse it for branches in the callee until a non-cursor effect forces a miss.
  const loop = planAsciiSwitch(label.statement, region);
  if (!loop || loop.position !== region.position || loop.input !== region.input) return;
  return { method, source, preserve, consume: loop.consume, exit: loop.exit };
}

/** The original suffix always starts at the save, even when the preceding branch also admits a probe. */
export function planAsciiTokenRegion(body: ts.Block): AsciiTokenRegion | undefined {
  const source = body.getSourceFile();
  if (
    !ts.isFunctionExpression(body.parent) ||
    !fixedParameters(body.parent) ||
    body.parent.parameters.length ||
    body.statements.length !== 6 ||
    !isClosedJsFile(source)
  )
    return;
  const [context, preceding, save, locate, eof, route] = body.statements;
  const local = localInitializer(context!);
  const state = tokenState(save!, locate!, eof!);
  const tail = tailRoute(route!);
  if (!local || !state || !tail || tail.context.text !== local.name) return;
  const cursor = closedCursor(source, tail.forward, state.position, state.input);
  const module = facts(source);
  const dispatch = module.methods.get(tail.dispatch);
  const dispatchSource = dispatch && sourceMethodIdentity(dispatch);
  const classifier = dispatch && tokenClassifier(dispatch, module);
  const options = thisMember(state.locations.expression);
  if (!cursor || !dispatchSource || !classifier || options !== classifier.options) return;
  const keys = [
    state.start,
    state.position,
    state.input,
    classifier.options,
    tail.dispatch,
    cursor.forward,
    cursor.reader,
  ];
  if (
    new Set(keys).size !== keys.length ||
    // The destination may be on String.prototype itself. The scanner validates charCodeAt before the save.
    [state.locations.name.text, tail.override.name.text, classifier.version, "charCodeAt"].includes(state.start)
  )
    return;
  const region: AsciiTokenRegion = {
    ...cursor,
    ...classifier,
    first: save!,
    context: tail.context,
    save: state.start,
    locations: state.locations.name.text,
    override: tail.override.name.text,
    dispatch: tail.dispatch,
    dispatchSource,
    // The punctuation proof runs before either cursor write. Its method
    // lookup must see the same value it would see after those writes.
    punctuation: [state.start, state.position].includes(classifier.otherMethod.name.text)
      ? undefined
      : planAsciiPunctuation(
          body.parent,
          module.methods.get(classifier.otherMethod.name.text),
          eof!,
          { ...state, options: classifier.options, version: classifier.version },
          module.methods,
          classifier.words,
        ),
  };
  const skip = planTokenSkip(preceding!, region, module.methods);
  return skip ? { ...region, skip } : region;
}

export interface AsciiTerminatedLoop {
  readonly position: string;
  readonly input: string;
  readonly terminator: string;
  readonly predicate: string;
  readonly bitmap: readonly number[];
  readonly cursor: ScanCursor;
}

function readTerminator(stmt: ts.Statement, name: string): string | undefined {
  if (!ts.isIfStatement(stmt) || stmt.elseStatement) return;
  const branch = singleStatement(stmt.thenStatement);
  const test = stripParens(stmt.expression);
  if (
    !branch ||
    !ts.isBreakStatement(branch) ||
    branch.label ||
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !identifier(test.left, name)
  )
    return;
  const terminator = stripParens(test.right);
  if (ts.isIdentifier(terminator) && terminator.text !== name) return terminator.text;
}

function asciiContinuation(statement: ts.Statement, character: string, position: string) {
  const alternatives: ts.Expression[] = [];
  let step = statement;
  while (ts.isIfStatement(step) && step.elseStatement) {
    alternatives.push(step.expression);
    step = step.elseStatement;
  }
  if (!ts.isBlock(step) || step.statements.length !== 2) return;
  const [stop, advance] = step.statements;
  const increment = expressionOf(advance);
  if (
    !increment ||
    !ts.isPrefixUnaryExpression(increment) ||
    increment.operator !== ts.SyntaxKind.PlusPlusToken ||
    thisMember(increment.operand) !== position ||
    !stop ||
    !ts.isIfStatement(stop) ||
    stop.elseStatement
  )
    return;
  const call = stripParens(stop.expression);
  if (
    !ts.isCallExpression(call) ||
    call.questionDotToken ||
    !ts.isIdentifier(call.expression) ||
    call.arguments.length !== 1 ||
    !identifier(call.arguments[0]!, character)
  )
    return;
  return { alternatives, predicateSite: call.expression };
}

/** A terminal break or the original loop. Only the plain cursor increments can disappear. */
export function planAsciiTerminatedLoop(loop: ts.ForStatement): AsciiTerminatedLoop | undefined {
  if (
    loop.initializer ||
    loop.condition ||
    loop.incrementor ||
    !ts.isBlock(loop.statement) ||
    loop.statement.statements.length !== 4 ||
    !loop.parent ||
    !ts.isBlock(loop.parent) ||
    !loop.parent.parent ||
    !ts.isFunctionExpression(loop.parent.parent)
  )
    return;
  const owner = loop.parent.parent;
  // A module-level function expression has no intervening outer block.
  if (!sourceMethodIdentity(owner)) return;
  const [eof, read, stop, route] = loop.statement.statements;
  if (!eof || !ts.isIfStatement(eof) || eof.elseStatement) return;
  const fields = cursorFields(eof.expression, ts.SyntaxKind.GreaterThanEqualsToken);
  const unit = localInitializer(read!);
  if (!fields || !unit || hasOtherUse(loop, unit.name)) return;
  const index = charCodeArgument(unit.value, fields.input);
  const terminator = readTerminator(stop!, unit.name);
  if (
    !index ||
    thisMember(index) !== fields.position ||
    !terminator ||
    !fixedParameters(owner) ||
    !owner.parameters.some(({ name }) => ts.isIdentifier(name) && name.text === terminator)
  )
    return;
  const source = loop.getSourceFile();
  const continuation = asciiContinuation(route!, unit.name, fields.position);
  if (!continuation || !isClosedJsFile(source)) return;
  const { predicates, writes } = facts(source);
  const { predicateSite, alternatives } = continuation;
  const predicate = predicateSite.text;
  if (namesBeforeScript(predicateSite).has(predicate)) return;
  const lexical = predicates.get(predicate);
  if (!lexical?.body || writes.has(predicate) || !fixedParameters(lexical) || lexical.parameters.length !== 1) return;
  const name = (lexical.parameters[0]!.name as ts.Identifier).text;
  const bitmap = [0, 0, 0, 0];
  for (let code = 0; code < 128; code++) {
    const guards = alternatives.map((test) => evaluate(test, unit.name, code));
    const stop = predicateResult(lexical.body, name, code);
    if (!guards.every((guard) => typeof guard === "boolean") || stop === undefined) return;
    if (!guards.some(Boolean) && !stop) bitmap[code >>> 5]! |= 1 << (code & 31);
  }
  const cursor = {
    ...cursorNodes((eof as ts.IfStatement).expression),
    runs: new Map<ts.Expression, ts.Node | string>([[predicateSite, lexical], ...charCodeCallees(read!)]),
  };
  if (bitmap.some(Boolean)) return { ...fields, terminator, predicate, bitmap, cursor };
}

export function planAsciiPrefix(loop: ts.WhileStatement): PrefixPlan | undefined {
  const fields = cursorFields(loop.expression, ts.SyntaxKind.LessThanToken);
  if (!fields || !ts.isBlock(loop.statement)) return;
  const { position, input } = fields;
  const [read, test, after] = loop.statement.statements;
  if (!read || !test || !ts.isIfStatement(test) || loop.statement.statements.length > 3) return;
  const localNames = loopLocals(loop);
  const character = localInitializer(read);
  if (
    !localNames ||
    !character ||
    hasOtherUse(loop, character.name) ||
    !ts.isCallExpression(character.value) ||
    character.value.questionDotToken ||
    character.value.arguments.length
  )
    return;
  const forward = thisMember(character.value.expression);
  const predicate = stripParens(test.expression);
  if (
    !forward ||
    !ts.isCallExpression(predicate) ||
    predicate.questionDotToken ||
    !ts.isIdentifier(predicate.expression) ||
    !predicate.arguments.length ||
    !identifier(predicate.arguments[0]!, character.name)
  )
    return;
  const passiveArguments = predicate.arguments.slice(1);
  if (!passiveArguments.every((arg): arg is ts.Identifier => ts.isIdentifier(arg) && localNames.has(arg.text))) return;
  const increment = expressionOf(test.thenStatement);
  if (
    !increment ||
    !ts.isBinaryExpression(increment) ||
    increment.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken ||
    thisMember(increment.left) !== position
  )
    return;
  const flag = expressionOf(after);
  if (
    after &&
    (!flag ||
      !ts.isBinaryExpression(flag) ||
      flag.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isIdentifier(flag.left) ||
      flag.left.text === character.name ||
      flag.right.kind !== ts.SyntaxKind.FalseKeyword)
  )
    return;
  const lastFlag = flag && ts.isBinaryExpression(flag) && ts.isIdentifier(flag.left) ? flag.left.text : undefined;
  if (lastFlag && !localNames.has(lastFlag)) return;
  const source = loop.getSourceFile();
  if (!isClosedJsFile(source)) return;
  const { predicates, writes } = facts(source);
  const name = predicate.expression.text;
  const classify = predicates.get(name);
  if (!classify?.body || writes.has(name) || !fixedParameters(classify) || !classify.parameters.length) return;
  const closed = closedCursor(source, forward, position, input);
  if (!closed) return;
  const { forwarder, runs, ...cursor } = closed;
  const bitmap = [0, 0, 0, 0];
  const exit = [0, 0, 0, 0];
  const parameter = (classify.parameters[0]!.name as ts.Identifier).text;
  for (let char = 0; char < 128; char++) {
    const accepted = predicateResult(classify.body, parameter, char);
    if (accepted === undefined || (accepted && evaluate(increment.right, character.name, char) !== 1)) return;
    if (accepted) bitmap[char >>> 5]! |= 1 << (char & 31);
    else if (isPlainLoopExit(test.elseStatement, character.name, char)) exit[char >>> 5]! |= 1 << (char & 31);
  }
  if (!bitmap.some((word) => word !== 0)) return;
  return {
    ...cursor,
    bitmap,
    exit,
    predicate: name,
    passiveArguments: passiveArguments.map(({ text }) => text),
    ...(lastFlag && { lastFlag }),
    cursor: {
      ...cursorNodes(loop.expression),
      runs: new Map([[character.value.expression, forwarder], [predicate.expression, classify], ...runs]),
    },
  };
}

export interface AsciiWordEnd {
  readonly word: ts.Identifier;
  readonly chunkStart: ts.Identifier;
  readonly exit: readonly number[];
}

/** A terminal ASCII word can return the original slice without running the escape or exit arm. */
export function planAsciiWordEnd(loop: ts.WhileStatement, prefix: PrefixPlan): AsciiWordEnd | undefined {
  const block = loop.parent;
  if (
    !ts.isBlock(block) ||
    !ts.isFunctionExpression(block.parent) ||
    !fixedParameters(block.parent) ||
    !ts.isBlock(loop.statement)
  )
    return;
  const [beforeReturn, result] = block.statements.slice(-2);
  if (beforeReturn !== loop || !result || !ts.isReturnStatement(result) || !result.expression) return;
  const value = stripParens(result.expression);
  if (
    !ts.isBinaryExpression(value) ||
    value.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
    !ts.isIdentifier(value.left) ||
    !ts.isCallExpression(value.right) ||
    value.right.questionDotToken ||
    value.right.arguments.length !== 2 ||
    !ts.isPropertyAccessExpression(value.right.expression) ||
    value.right.expression.questionDotToken ||
    !ts.isIdentifier(value.right.expression.name) ||
    value.right.expression.name.text !== "slice" ||
    thisMember(value.right.expression.expression) !== prefix.input ||
    thisMember(value.right.arguments[1]!) !== prefix.position
  )
    return;
  const chunkStart = value.right.arguments[0]!;
  const locals = loopLocals(loop);
  if (
    !ts.isIdentifier(chunkStart) ||
    !locals?.has(chunkStart.text) ||
    !locals.has(value.left.text) ||
    prefix.lastFlag === chunkStart.text ||
    prefix.lastFlag === value.left.text
  )
    return;
  const [read, test] = loop.statement.statements;
  const character = read && localInitializer(read);
  if (!character || !test || !ts.isIfStatement(test) || !test.elseStatement || !ts.isIfStatement(test.elseStatement))
    return;
  const special = test.elseStatement;
  const exitArm = special.elseStatement && singleStatement(special.elseStatement);
  const marker = stripParens(special.expression);
  if (
    !exitArm ||
    !ts.isBreakStatement(exitArm) ||
    exitArm.label ||
    !ts.isBinaryExpression(marker) ||
    marker.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    !identifier(marker.left, character.name) ||
    !ts.isNumericLiteral(marker.right)
  )
    return;
  const escapeCode = Number(marker.right.text);
  if (!Number.isInteger(escapeCode) || escapeCode < 0 || escapeCode >= 128) return;
  const exit = prefix.bitmap.map((word) => ~word);
  exit[escapeCode >>> 5]! &= ~(1 << (escapeCode & 31));
  return { word: value.left, chunkStart, exit };
}

export interface AsciiWordEntry {
  readonly prefix: PrefixPlan;
  readonly exit: readonly number[];
  readonly flag: string;
  readonly options: string;
  readonly version: string;
}

/** Recognize every statement before the terminal word loop. The passive
 * classifier argument needs a side-effect-free numeric comparison; the
 * ASCII bitmap is independent of the comparison's value. */
export function planAsciiWordEntry(body: ts.Block): AsciiWordEntry | undefined {
  const [reset, binding, check, loop] = body.statements;
  if (body.statements.length !== 5 || !loop || !ts.isWhileStatement(loop)) return;
  const prefix = planAsciiPrefix(loop);
  const tail = prefix && planAsciiWordEnd(loop, prefix);
  if (!prefix || !tail || prefix.passiveArguments.length !== 1) return;
  const assign = expressionOf(reset);
  if (
    !assign ||
    !ts.isBinaryExpression(assign) ||
    assign.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    assign.right.kind !== ts.SyntaxKind.FalseKeyword
  )
    return;
  const flag = thisMember(assign.left);
  if (!flag) return;
  if (!binding || !ts.isVariableStatement(binding) || binding.declarationList.flags & ts.NodeFlags.BlockScoped) return;
  const expected = new Set([tail.word.text, tail.chunkStart.text, ...(prefix.lastFlag ? [prefix.lastFlag] : [])]);
  if (binding.declarationList.declarations.length !== expected.size) return;
  for (const { name, initializer } of binding.declarationList.declarations) {
    if (!ts.isIdentifier(name) || !expected.delete(name.text) || !initializer) return;
    const value = stripParens(initializer);
    if (name.text === tail.word.text) {
      if (!ts.isStringLiteral(value) || value.text !== "") return;
    } else if (name.text === tail.chunkStart.text) {
      if (thisMember(value) !== prefix.position) return;
    } else if (value.kind !== ts.SyntaxKind.TrueKeyword) return;
  }
  const compare = check && localInitializer(check);
  const predicate = ts.isBlock(loop.statement) && loop.statement.statements[1];
  if (!predicate || !ts.isIfStatement(predicate)) return;
  const condition = stripParens(predicate.expression);
  if (
    !ts.isCallExpression(condition) ||
    !ts.isIdentifier(condition.expression) ||
    namesBeforeScript(condition.expression).has(prefix.predicate) ||
    !compare ||
    compare.name !== prefix.passiveArguments[0] ||
    [tail.word.text, tail.chunkStart.text, prefix.lastFlag].includes(compare.name)
  )
    return;
  const fields = versionFields(compare.value);
  if (
    !fields ||
    [prefix.position, prefix.input, prefix.forward, prefix.reader, fields.options, fields.version].includes(flag)
  )
    return;
  return { prefix, exit: tail.exit, flag, ...fields };
}

function sourceMethodIdentity(node: ts.FunctionExpression): string | undefined {
  const assignment = node.parent;
  if (
    node.pos < 0 ||
    !assignment ||
    !ts.isBinaryExpression(assignment) ||
    assignment.right !== node ||
    !ts.isPropertyAccessExpression(assignment.left) ||
    !assignment.parent ||
    !ts.isExpressionStatement(assignment.parent) ||
    !assignment.parent.parent ||
    !ts.isSourceFile(assignment.parent.parent)
  )
    return;
  const source = node.getSourceFile();
  return source.fileName + ":" + node.getStart(source) + ":" + node.end;
}

const admittedMethods = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/** Only closures used by a proved cursor operation get a compiler-private identity. */
export function asciiPrefixMethodIdentity(node: ts.Node): string | undefined {
  const identity = ts.isFunctionExpression(node) && sourceMethodIdentity(node);
  if (!identity) return;
  const source = node.getSourceFile();
  let methods = admittedMethods.get(source);
  if (!methods) {
    const found = new Set<string>();
    const visit = (item: ts.Node) => {
      if (ts.isWhileStatement(item)) {
        const plan = planAsciiPrefix(item);
        if (plan) {
          found.add(plan.forwardSource);
          found.add(plan.readerSource);
        }
        const trivia = planAsciiSwitch(item)?.trivia;
        if (trivia) {
          found.add(trivia.lineSource);
          found.add(trivia.blockSource);
        }
      }
      if (ts.isBlock(item) && ts.isFunctionExpression(item.parent) && item.statements.length === 6) {
        const plan = planAsciiTokenRegion(item);
        if (plan) {
          found.add(plan.forwardSource);
          found.add(plan.readerSource);
          found.add(plan.dispatchSource);
          if (plan.skip) found.add(plan.skip.source);
          if (plan.punctuation) found.add(plan.punctuation.otherSource);
          if (plan.punctuation?.preview) found.add(plan.punctuation.preview.source);
        }
      }
      ts.forEachChild(item, visit);
    };
    visit(source);
    admittedMethods.set(source, (methods = found));
  }
  return methods.has(identity) ? identity : undefined;
}

/** What one switch iteration observably does for a known code unit. */
function switchStep(
  statement: ts.SwitchStatement,
  character: string,
  value: number,
  position: string,
  label: string,
  falsy?: Pick<AsciiTokenRegion, "options" | "locations">,
): "consume" | "exit" | undefined {
  const clauses = statement.caseBlock.clauses;
  let index = clauses.findIndex(
    (c) => ts.isCaseClause(c) && Number((c.expression as ts.NumericLiteral).text) === value,
  );
  if (index < 0) index = clauses.findIndex(ts.isDefaultClause);
  if (index < 0) return;
  let incremented = false;
  function walk(stmt: ts.Statement): "next" | "consume" | "exit" | undefined {
    if (ts.isBlock(stmt)) {
      for (const child of stmt.statements) {
        const step = walk(child);
        if (step !== "next") return step;
      }
      return "next";
    }
    if (ts.isBreakStatement(stmt)) {
      if (stmt.label) return stmt.label.text === label && !incremented ? "exit" : undefined;
      return incremented ? "consume" : undefined;
    }
    if (ts.isIfStatement(stmt)) {
      const flag = falsy && propertyOf(stmt.expression);
      const result =
        falsy && flag && flag.name.text === falsy.locations && thisMember(flag.expression) === falsy.options
          ? false
          : evaluate(stmt.expression, character, value);
      if (typeof result !== "boolean") return;
      return result ? walk(stmt.thenStatement) : stmt.elseStatement ? walk(stmt.elseStatement) : "next";
    }
    const expr = expressionOf(stmt);
    if (
      !incremented &&
      expr &&
      (ts.isPrefixUnaryExpression(expr) || ts.isPostfixUnaryExpression(expr)) &&
      expr.operator === ts.SyntaxKind.PlusPlusToken &&
      thisMember(expr.operand) === position
    ) {
      incremented = true;
      return "next";
    }
  }
  for (; index < clauses.length; index++) {
    for (const stmt of clauses[index]!.statements) {
      const step = walk(stmt);
      if (step !== "next") return step;
    }
  }
  return incremented ? "consume" : undefined;
}

/** Derive consume and exit masks independently. Unproved effects resume the exact source loop. */
export function planAsciiSwitch(loop: ts.WhileStatement, falsy?: Pick<AsciiTokenRegion, "options" | "locations">) {
  const label = loop.parent;
  if (
    !ts.isLabeledStatement(label) ||
    !ts.isBlock(label.parent) ||
    !ts.isFunctionLike(label.parent.parent) ||
    !ts.isBlock(loop.statement) ||
    loop.statement.statements.length !== 2
  )
    return;
  const [first, dispatch] = loop.statement.statements;
  if (
    !first ||
    !dispatch ||
    !ts.isSwitchStatement(dispatch) ||
    !ts.isVariableStatement(first) ||
    first.declarationList.flags & ts.NodeFlags.BlockScoped
  )
    return;
  const fields = cursorFields(loop.expression, ts.SyntaxKind.LessThanToken);
  const local = localInitializer(first);
  if (!fields || !local || !identifier(dispatch.expression, local.name)) return;
  const { position, input } = fields;
  const read = local.value;
  if (
    !ts.isCallExpression(read) ||
    read.questionDotToken ||
    !ts.isPropertyAccessExpression(read.expression) ||
    !ts.isIdentifier(read.expression.name) ||
    read.expression.name.text !== "charCodeAt" ||
    read.expression.questionDotToken ||
    thisMember(read.expression.expression) !== input ||
    read.arguments.length !== 1 ||
    thisMember(read.arguments[0]!) !== position
  )
    return;
  const source = loop.getSourceFile();
  if (!isClosedJsFile(source) || hasOtherUse(loop, local.name)) return;
  const redeclares = (n: ts.Node): boolean =>
    (ts.isIdentifier(n) && n.text === local.name && isBindingSiteName(n)) || ts.forEachChild(n, redeclares) === true;
  if (
    redeclares(dispatch) ||
    dispatch.caseBlock.clauses.some((c) => ts.isCaseClause(c) && !ts.isNumericLiteral(c.expression))
  )
    return;
  const consume = [0, 0, 0, 0],
    exit = [0, 0, 0, 0];
  for (let char = 0; char < 128; char++) {
    const effect = switchStep(dispatch, local.name, char, position, label.label.text, falsy);
    if (!effect) continue;
    const mask = effect === "consume" ? consume : exit;
    mask[char >>> 5]! |= 1 << (char & 31);
  }
  if (!consume.some(Boolean) || !exit.some(Boolean)) return;
  const shape =
    switchStep(dispatch, local.name, 160, position, label.label.text) === "consume"
      ? proveTriviaShape(dispatch, position, input, label.label.text, facts(source))
      : undefined;
  const lineSource = shape && sourceMethodIdentity(shape.line);
  const blockSource = shape && sourceMethodIdentity(shape.block);
  const lineTarget = shape?.line.parent;
  const blockTarget = shape?.block.parent;
  const trivia =
    shape &&
    lineSource &&
    blockSource &&
    lineTarget &&
    blockTarget &&
    ts.isBinaryExpression(lineTarget) &&
    ts.isPropertyAccessExpression(lineTarget.left) &&
    ts.isBinaryExpression(blockTarget) &&
    ts.isPropertyAccessExpression(blockTarget.left)
      ? {
          options: shape.options,
          locations: shape.locations,
          callback: shape.callback,
          lineMethod: lineTarget.left.name.text,
          lineSource,
          blockMethod: blockTarget.left.name.text,
          blockSource,
        }
      : undefined;
  const cursor = {
    ...cursorNodes(loop.expression),
    runs: new Map<ts.Expression, ts.Node | string>(charCodeCallees(first)),
  };
  return { position, input, consume, exit, trivia, cursor };
}
