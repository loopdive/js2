// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { stripParens } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { backwardArrayScan } from "../arrays/backward-array-scan.js";
import { prototypeMethodCandidate } from "./prototype-method-targets.js";

function property(raw: ts.Expression | undefined) {
  const expr = raw && stripParens(raw);
  if (expr && ts.isPropertyAccessExpression(expr) && !expr.questionDotToken && ts.isIdentifier(expr.name))
    return { owner: stripParens(expr.expression), key: expr.name.text };
}

function binary(node: ts.Expression | undefined, operator: ts.SyntaxKind) {
  const expr = node && stripParens(node);
  return expr && ts.isBinaryExpression(expr) && expr.operatorToken.kind === operator ? expr : undefined;
}

function invokedField(raw: ts.Expression) {
  const call = stripParens(raw);
  if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length) return;
  const field = property(call.expression);
  if (field?.owner.kind === ts.SyntaxKind.ThisKeyword) return field.key;
}

function bitGetter(fn: ts.FunctionExpression) {
  const [ret] = fn.body.statements;
  if (fn.body.statements.length !== 1 || !ret || !ts.isReturnStatement(ret)) return;
  const test = binary(ret.expression, ts.SyntaxKind.GreaterThanToken);
  if (!test || !ts.isNumericLiteral(test.right) || Number(test.right.text) !== 0) return;
  const mask = binary(test.left, ts.SyntaxKind.AmpersandToken);
  const bits = property(mask?.left);
  if (!mask || !bits) return;
  const scan = invokedField(bits.owner);
  const operand = stripParens(mask.right);
  if (scan && (ts.isIdentifier(operand) || ts.isNumericLiteral(operand))) return { scan, bits: bits.key, operand };
}

function collect(source: ts.SourceFile) {
  const getters = new Map<string, (ReturnType<typeof bitGetter> & { id: string }) | null>();
  const scans = new Map<string, (ReturnType<typeof backwardArrayScan> & { id: string }) | null>();
  const hints = new WeakMap<ts.FunctionExpression, string>();
  for (const stmt of source.statements) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const set = binary(stmt.expression, ts.SyntaxKind.EqualsToken);
    if (!set || !ts.isFunctionExpression(set.right)) continue;
    const fn = set.right;
    if (
      fn.name ||
      fn.parameters.length ||
      fn.asteriskToken ||
      fn.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword)
    )
      continue;
    const field = property(set.left);
    if (!field) continue;
    const descriptor = field.key === "get" ? property(field.owner) : undefined;
    const getter = descriptor && bitGetter(fn);
    const scan = fn.body.statements.length === 1 && backwardArrayScan(fn.body.statements[0]!, true);
    const id = prototypeMethodCandidate(fn) ?? "scope-closure:" + source.fileName + ":" + fn.getStart(source);
    if (
      getter &&
      (!ts.isIdentifier(getter.operand) || getter.operand.text !== "arguments") &&
      descriptor &&
      ts.isIdentifier(descriptor.owner)
    ) {
      getters.set(descriptor.key, getters.has(descriptor.key) ? null : { ...getter, id });
      hints.set(fn, id);
    }
    if (scan && [...scan.operands, ...scan.exclude].every((op) => typeof op === "number" || op.text !== "arguments")) {
      scans.set(field.key, scans.has(field.key) ? null : { ...scan, id });
      hints.set(fn, id);
    }
  }
  return { getters, scans, hints };
}

const cached = new WeakMap<ts.SourceFile, ReturnType<typeof collect>>();
function candidates(source: ts.SourceFile) {
  let plans = cached.get(source);
  if (!plans) {
    plans = collect(source);
    cached.set(source, plans);
  }
  return plans;
}
export function scopeScanClosureHint(fn: ts.FunctionExpression) {
  return candidates(fn.getSourceFile()).hints.get(fn);
}

function inertArgument(raw: ts.Expression): boolean {
  const expr = stripParens(raw);
  if (ts.isIdentifier(expr) || ts.isNumericLiteral(expr) || ts.isStringLiteral(expr)) return true;
  const add = binary(expr, ts.SyntaxKind.PlusToken);
  return !!add && inertArgument(add.left) && inertArgument(add.right);
}

function literalDemand(stmt: ts.Statement | undefined) {
  if (!stmt || !ts.isIfStatement(stmt) || stmt.elseStatement) return;
  const then = stmt.thenStatement;
  const action = ts.isBlock(then) && then.statements.length === 1 ? then.statements[0] : then;
  if (!action || !ts.isExpressionStatement(action) || !ts.isCallExpression(action.expression)) return;
  const effect = property(action.expression.expression);
  if (
    effect?.owner.kind !== ts.SyntaxKind.ThisKeyword ||
    action.expression.questionDotToken ||
    !action.expression.arguments.every(inertArgument)
  )
    return;
  const guard = binary(stmt.expression, ts.SyntaxKind.AmpersandAmpersandToken);
  if (!guard) return;
  const either = binary(guard.right, ts.SyntaxKind.BarBarToken);
  const tests = (either ? [either.left, either.right] : [guard.right]).map((expr) => {
    const test = binary(expr, ts.SyntaxKind.EqualsEqualsEqualsToken);
    if (!test) return;
    const name = stripParens(test.left),
      literal = stripParens(test.right);
    if (ts.isIdentifier(name) && ts.isStringLiteral(literal)) return { name, literal: literal.text };
  });
  const first = tests[0];
  if (!first || !tests.every((test) => test && test.name.text === first.name.text)) return;
  const field = property(guard.left);
  return {
    field: field?.owner.kind === ts.SyntaxKind.ThisKeyword ? field.key : undefined,
    name: first.name,
    literals: tests.map((test) => test!.literal),
    condition: stripParens(guard.left),
  };
}

function negativeMask(raw: ts.Expression) {
  const expr = stripParens(raw);
  if (!ts.isPrefixUnaryExpression(expr) || expr.operator !== ts.SyntaxKind.ExclamationToken) return;
  const mask = binary(expr.operand, ts.SyntaxKind.AmpersandToken);
  const bits = property(mask?.left);
  if (!mask || !bits) return;
  const scan = invokedField(bits.owner);
  const operand = stripParens(mask.right);
  if (scan && (ts.isNumericLiteral(operand) || (ts.isIdentifier(operand) && operand.text !== "arguments")))
    return { scan, bits: bits.key, operand };
}

/** A run of literal-demand guards on one backward scan. A second scan can
 * share the selected element when it differs only by an exclusion mask. */
export function planScopeScanGuards(stmts: readonly ts.Statement[], start: number) {
  const first = literalDemand(stmts[start]);
  const second = literalDemand(stmts[start + 1]);
  if (
    !first?.field ||
    !second?.field ||
    first.name.text !== second.name.text ||
    first.field === second.field ||
    first.literals.length !== 1 ||
    second.literals.length !== 1 ||
    stmts[start]?.parent !== stmts[start + 1]?.parent ||
    !stmts[start + 2]
  )
    return;
  const previous = stmts[start - 1];
  if (!previous || !ts.isVariableStatement(previous) || previous.declarationList.declarations.length !== 1) return;
  const [name] = previous.declarationList.declarations;
  if (!name || !ts.isIdentifier(name.name) || name.name.text !== first.name.text || !property(name.initializer)) return;
  const { getters, scans } = candidates(first.name.getSourceFile());
  const a = getters.get(first.field),
    b = getters.get(second.field);
  if (!a || !b || a.scan !== b.scan || a.bits !== b.bits) return;
  const scan = scans.get(a.scan);
  if (!scan || scan.bits !== a.bits || scan.exclude.length) return;
  const basic = {
    first,
    second,
    scan,
    method: a.scan,
    targets: [a.id, b.id, scan.id],
    getterMasks: [a.operand, b.operand],
    extra: undefined,
  };
  const third = literalDemand(stmts[start + 2]);
  const fourth = literalDemand(stmts[start + 3]);
  if (
    !third ||
    !fourth?.field ||
    third.name.text !== first.name.text ||
    fourth.name.text !== first.name.text ||
    stmts[start + 2]?.parent !== stmts[start]?.parent ||
    stmts[start + 3]?.parent !== stmts[start]?.parent ||
    new Set([first.field, second.field, fourth.field]).size !== 3 ||
    !stmts[start + 4]
  )
    return basic;
  const negated = negativeMask(third.condition),
    getter = getters.get(fourth.field);
  if (!negated || negated.bits !== scan.bits || !getter || getter.scan !== a.scan || getter.bits !== scan.bits)
    return basic;
  const alternate = scans.get(negated.scan);
  const binding = (op: (typeof scan.operands)[number]) => (typeof op === "number" ? op : op.text);
  if (
    !alternate?.exclude.length ||
    alternate.array !== scan.array ||
    alternate.bits !== scan.bits ||
    alternate.operands.length !== scan.operands.length ||
    !alternate.operands.every((op, i) => binding(op) === binding(scan.operands[i]!))
  )
    return basic;
  const extraNames = [...new Set([...third.literals, ...fourth.literals])].filter(
    (name) => !first.literals.includes(name) && !second.literals.includes(name),
  );
  if (extraNames.length !== 1) return basic;
  return {
    ...basic,
    targets: [...basic.targets, alternate.id, getter.id],
    getterMasks: [...basic.getterMasks, negated.operand, getter.operand],
    extra: { method: negated.scan, getter: fourth.field, literal: extraNames[0]!, exclude: alternate.exclude },
  };
}
