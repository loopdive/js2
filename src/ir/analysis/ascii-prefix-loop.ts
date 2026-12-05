// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { hasDynamicScope, isBindingSiteName, identifierWritesOf, stripParens } from "../../shared/binding-writes.js";

export interface PrefixPlan {
  readonly position: string;
  readonly input: string;
  readonly forward: string;
  readonly forwardSource: string;
  readonly reader: string;
  readonly readerSource: string;
  readonly bitmap: readonly number[];
  readonly predicate: string;
  readonly passiveArguments: readonly string[];
  readonly lastFlag?: string;
}

const thisMember = (expression: ts.Expression): string | undefined => {
  const node = stripParens(expression);
  return ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.name) &&
    !node.questionDotToken &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword
    ? node.name.text
    : undefined;
};
const identifier = (expression: ts.Expression, name: string) => {
  const node = stripParens(expression);
  return ts.isIdentifier(node) && node.text === name;
};
const singleStatement = (stmt: ts.Statement): ts.Statement | undefined =>
  ts.isBlock(stmt) ? (stmt.statements.length === 1 ? stmt.statements[0] : undefined) : stmt;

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
  if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) return;
  const declaration = stmt.declarationList.declarations[0]!;
  if (ts.isIdentifier(declaration.name) && declaration.initializer)
    return {
      name: declaration.name.text,
      value: stripParens(declaration.initializer),
    };
}

function charCodeRead(expression: ts.Expression, input: string, parameter: string): boolean {
  const node = stripParens(expression);
  return (
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    node.arguments.length === 1 &&
    identifier(node.arguments[0]!, parameter) &&
    ts.isPropertyAccessExpression(node.expression) &&
    !node.expression.questionDotToken &&
    node.expression.name.text === "charCodeAt" &&
    thisMember(node.expression.expression) === input
  );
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
function hasOtherUse(loop: ts.WhileStatement, name: string): boolean {
  const mentions = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name) || ts.forEachChild(node, mentions) === true;
  const visit = (node: ts.Node): boolean =>
    node === loop ? false : (ts.isIdentifier(node) && node.text === name) || ts.forEachChild(node, visit) === true;
  const captures = (node: ts.Node): boolean =>
    ts.isFunctionLike(node) ? mentions(node) : ts.forEachChild(node, captures) === true;
  return visit(loop.parent.parent) || captures(loop);
}

function cursorFields(loop: ts.WhileStatement) {
  const condition = stripParens(loop.expression);
  if (
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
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

function isClosedJsModule(source: ts.SourceFile) {
  return (
    /\.[cm]?js$/i.test(source.fileName) &&
    ts.isExternalModule(source) &&
    !hasDynamicScope(source) &&
    !facts(source).mentionsEval
  );
}

export function planAsciiPrefix(loop: ts.WhileStatement): PrefixPlan | undefined {
  const fields = cursorFields(loop);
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
  if (!isClosedJsModule(source)) return;
  const { predicates, methods, writes } = facts(source);
  const name = predicate.expression.text;
  const classify = predicates.get(name);
  const forwarder = methods.get(forward);
  if (
    !classify?.body ||
    writes.has(name) ||
    !fixedParameters(classify) ||
    !classify.parameters.length ||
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
  const bitmap = [0, 0, 0, 0];
  const parameter = (classify.parameters[0]!.name as ts.Identifier).text;
  for (let char = 0; char < 128; char++) {
    const accepted = predicateResult(classify.body, parameter, char);
    if (accepted === undefined || (accepted && evaluate(increment.right, character.name, char) !== 1)) return;
    if (accepted) bitmap[char >>> 5]! |= 1 << (char & 31);
  }
  if (!bitmap.some((word) => word !== 0)) return;
  const forwardSource = sourceMethodIdentity(forwarder);
  const readerSource = sourceMethodIdentity(leaf);
  if (!forwardSource || !readerSource || [input, position, forward, reader].includes("length")) return;
  return {
    position,
    input,
    forward,
    forwardSource,
    reader,
    readerSource,
    bitmap,
    predicate: name,
    passiveArguments: passiveArguments.map(({ text }) => text),
    ...(lastFlag && { lastFlag }),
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

function sourceMethodIdentity(node: ts.FunctionExpression): string | undefined {
  if (node.pos < 0) return;
  const source = node.getSourceFile();
  return source.fileName + ":" + node.getStart(source) + ":" + node.end;
}

const admittedMethods = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/** Only closures that can feed a proved loop get a compiler-private identity. */
export function asciiPrefixMethodIdentity(node: ts.Node): string | undefined {
  if (
    !ts.isFunctionExpression(node) ||
    node.pos < 0 ||
    !node.parent ||
    !ts.isBinaryExpression(node.parent) ||
    node.parent.right !== node ||
    !ts.isPropertyAccessExpression(node.parent.left) ||
    !node.parent.parent ||
    !ts.isExpressionStatement(node.parent.parent) ||
    !node.parent.parent.parent ||
    !ts.isSourceFile(node.parent.parent.parent)
  )
    return;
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
      }
      ts.forEachChild(item, visit);
    };
    visit(source);
    admittedMethods.set(source, (methods = found));
  }
  const id = sourceMethodIdentity(node);
  return id && methods.has(id) ? id : undefined;
}

/** What one switch iteration observably does for a known code unit. */
function switchStep(
  statement: ts.SwitchStatement,
  character: string,
  value: number,
  position: string,
  label: string,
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
      const result = evaluate(stmt.expression, character, value);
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
export function planAsciiSwitch(loop: ts.WhileStatement) {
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
  const fields = cursorFields(loop);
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
  if (!isClosedJsModule(source) || hasOtherUse(loop, local.name)) return;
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
    const effect = switchStep(dispatch, local.name, char, position, label.label.text);
    if (!effect) continue;
    const mask = effect === "consume" ? consume : exit;
    mask[char >>> 5]! |= 1 << (char & 31);
  }
  if (consume.some(Boolean) && exit.some(Boolean)) return { position, input, consume, exit };
}
