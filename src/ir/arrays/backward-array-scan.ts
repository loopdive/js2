// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { stripParens } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { asVal, irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { onPreparedDynamicLane, type LaneResolver } from "../functions/function-object-lowering.js";
import type { ScopeBinding } from "../from-ast.js";

type MaskOperand = number | ts.Identifier;
export interface BackwardMaskBinding {
  readonly type: IrType;
  readonly read: () => IrValueId;
}

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });
const REF = irVal({ kind: "externref" });
const BOOL = irBool();

function field(raw: ts.Expression): { owner: ts.Expression; key: string } | undefined {
  const expr = stripParens(raw);
  if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken && ts.isIdentifier(expr.name))
    return { owner: stripParens(expr.expression), key: expr.name.text };
}

function singleton(list: ts.VariableDeclarationList | ts.Expression | undefined, constant = false) {
  if (
    !list ||
    !ts.isVariableDeclarationList(list) ||
    list.flags & (ts.NodeFlags.Using | (constant ? 0 : ts.NodeFlags.Const)) ||
    list.declarations.length !== 1
  )
    return;
  const [decl] = list.declarations;
  if (decl?.initializer && ts.isIdentifier(decl.name))
    return { name: decl.name.text, value: stripParens(decl.initializer) };
}

function reads(expr: ts.Expression | undefined, name: string) {
  const node = expr && stripParens(expr);
  return node && ts.isIdentifier(node) && node.text === name;
}

function maskOperands(expr: ts.Expression, output: MaskOperand[]): boolean {
  const node = stripParens(expr);
  if (output.length === 4) return false;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarToken)
    return maskOperands(node.left, output) && maskOperands(node.right, output);
  if (ts.isNumericLiteral(node)) output.push(Number(node.text) | 0);
  else if (ts.isIdentifier(node)) output.push(node);
  else return false;
  return true;
}

/** One descending cursor, one own-array element, one own field and a bitwise
 * test. No source effect is committed by the fast path before its return. */
export function backwardArrayScan(statement: ts.Statement, allowExclude = false) {
  if (!ts.isForStatement(statement) || !ts.isBlock(statement.statement)) return;
  const body = statement.parent;
  if (!ts.isBlock(body) || body.statements.length !== 1) return;
  const fn = body.parent;
  if (
    !(ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn)) ||
    fn.body !== body ||
    fn.asteriskToken ||
    fn.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword)
  )
    return;
  const cursor = singleton(statement.initializer);
  if (!cursor || !ts.isBinaryExpression(cursor.value) || cursor.value.operatorToken.kind !== ts.SyntaxKind.MinusToken)
    return;
  const last = field(cursor.value.left);
  const step = stripParens(cursor.value.right);
  const array = last && field(last.owner);
  if (
    last?.key !== "length" ||
    array?.owner.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isNumericLiteral(step) ||
    Number(step.text) !== 1
  )
    return;
  const next = statement.incrementor && stripParens(statement.incrementor);
  if (
    !next ||
    !(ts.isPrefixUnaryExpression(next) || ts.isPostfixUnaryExpression(next)) ||
    next.operator !== ts.SyntaxKind.MinusMinusToken ||
    !reads(next.operand, cursor.name)
  )
    return;
  if (statement.condition) {
    const condition = stripParens(statement.condition);
    if (
      !ts.isBinaryExpression(condition) ||
      condition.operatorToken.kind !== ts.SyntaxKind.GreaterThanEqualsToken ||
      !reads(condition.left, cursor.name)
    )
      return;
    const floor = stripParens(condition.right);
    if (!ts.isNumericLiteral(floor) || Number(floor.text) !== 0) return;
  }
  const [load, branch] = statement.statement.statements;
  if (
    statement.statement.statements.length !== 2 ||
    !load ||
    !ts.isVariableStatement(load) ||
    !branch ||
    !ts.isIfStatement(branch) ||
    branch.elseStatement
  )
    return;
  const element = singleton(load.declarationList, true);
  if (
    !element ||
    element.name === cursor.name ||
    !ts.isElementAccessExpression(element.value) ||
    element.value.questionDotToken
  )
    return;
  if (
    fn.parameters.some(({ name }) => !ts.isIdentifier(name) || name.text === cursor.name || name.text === element.name)
  )
    return;
  const source = field(element.value.expression);
  if (
    source?.owner.kind !== ts.SyntaxKind.ThisKeyword ||
    source.key !== array.key ||
    !reads(element.value.argumentExpression, cursor.name)
  )
    return;
  const condition = stripParens(branch.expression);
  const conjunction =
    allowExclude &&
    ts.isBinaryExpression(condition) &&
    condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ? condition
      : undefined;
  const included = conjunction ? stripParens(conjunction.left) : condition;
  if (!ts.isBinaryExpression(included) || included.operatorToken.kind !== ts.SyntaxKind.AmpersandToken) return;
  const bits = field(included.left);
  if (!bits || !reads(bits.owner, element.name)) return;
  const exclude: MaskOperand[] = [];
  if (conjunction) {
    const not = stripParens(conjunction.right);
    if (!ts.isPrefixUnaryExpression(not) || not.operator !== ts.SyntaxKind.ExclamationToken) return;
    const excluded = stripParens(not.operand);
    if (!ts.isBinaryExpression(excluded) || excluded.operatorToken.kind !== ts.SyntaxKind.AmpersandToken) return;
    const excludedBits = field(excluded.left);
    if (
      excludedBits?.key !== bits.key ||
      !reads(excludedBits.owner, element.name) ||
      !maskOperands(excluded.right, exclude)
    )
      return;
  }
  const bodyReturn = branch.thenStatement;
  const hit = ts.isBlock(bodyReturn) && bodyReturn.statements.length === 1 ? bodyReturn.statements[0] : bodyReturn;
  if (!hit || !ts.isReturnStatement(hit) || !reads(hit.expression, element.name)) return;
  const operands: MaskOperand[] = [];
  if (!maskOperands(included.right, operands)) return;
  if (
    [...operands, ...exclude].some(
      (op) => typeof op !== "number" && (op.text === cursor.name || op.text === element.name),
    )
  )
    return;
  return { array: array.key, bits: bits.key, operands, exclude };
}

/** Resolve all bindings before emitting any speculative reads. */
export function prepareBackwardScanMask(
  operands: readonly MaskOperand[],
  binding: (identifier: ts.Identifier) => BackwardMaskBinding | undefined,
) {
  let dynamic = 0;
  const inputs = operands.map((op) => {
    if (typeof op === "number")
      return { kind: "i32", read: (b: IrFunctionBuilder) => b.emitConst({ kind: "i32", value: op }, I32) };
    const storage = binding(op);
    if (!storage) return;
    const type = asVal(storage.type);
    if (type?.kind === "f64" || (type?.kind === "i32" && !type.symbol)) return { kind: type.kind, read: storage.read };
    if (storage.type.kind === "dynamic" && dynamic++ === 0) return { kind: "carrier", read: storage.read };
  });
  if (inputs.some((input) => !input)) return;
  return (b: IrFunctionBuilder) => {
    let valid: IrValueId | undefined, mask: IrValueId | undefined, carrier: IrValueId | undefined;
    for (const { kind, read } of inputs as NonNullable<(typeof inputs)[number]>[]) {
      let value = read(b);
      if (kind === "carrier") {
        carrier = b.emitCoerceToExternref(value);
        continue;
      }
      if (kind === "f64") {
        const bound = b.emitConst({ kind: "f64", value: 0x80000000 }, F64);
        const inRange = b.emitBinary("f64.lt", b.emitUnary("f64.abs", value, F64), bound, BOOL);
        valid = valid === undefined ? inRange : b.emitBinary("i32.and", valid, inRange, BOOL);
        value = b.emitUnary("i32.trunc_sat_f64_s", value, I32);
      }
      mask = mask === undefined ? value : b.emitBinary("i32.or", mask, value, I32);
    }
    return { valid, mask, carrier };
  };
}

export function emitBackwardArrayScan(
  statement: ts.Statement,
  host: {
    builder: IrFunctionBuilder;
    resolver?: LaneResolver;
    scope: ReadonlyMap<string, ScopeBinding>;
    returnType: IrType | null;
    sourceMap?: unknown;
    noEarlyReturn?: boolean;
  },
  binding: (identifier: ts.Identifier) => BackwardMaskBinding | undefined,
) {
  const { builder: b, returnType, resolver, scope } = host;
  if (
    host.sourceMap ||
    host.noEarlyReturn ||
    !onPreparedDynamicLane(resolver) ||
    !returnType ||
    (returnType.kind !== "dynamic" && asVal(returnType)?.kind !== "externref")
  )
    return;
  const receiver = scope.get("this");
  if (receiver?.kind !== "local" || receiver.type.kind !== "dynamic") return;
  const receiverValue = receiver.value;
  const plan = backwardArrayScan(statement);
  if (!plan) return;
  const prepared = prepareBackwardScanMask(plan.operands, binding);
  if (!prepared) return;
  const { valid, mask, carrier } = prepared(b);

  function probe() {
    const literal = (text: string) => b.emitCoerceToExternref(b.emitStringConst(text));
    const hit = b.emitCall(
      irIntrinsicFuncRef("js.object.try-array-backward-mask-scan"),
      [
        b.emitCoerceToExternref(receiverValue),
        literal(plan!.array),
        literal(plan!.bits),
        mask ?? b.emitConst({ kind: "i32", value: 0 }, I32),
        carrier ?? b.emitConst({ kind: "null", ty: REF }, REF),
      ],
      REF,
    )!;
    const then = b.collectBodyInstrs(() =>
      b.emitEarlyReturn(returnType!.kind === "dynamic" ? b.emitBox(hit, irDynamic()) : hit),
    );
    b.emitIfStmt({ cond: b.emitUnary("i32.eqz", b.emitRefIsNull(hit), BOOL), then, else: [] });
  }
  if (valid === undefined) probe();
  else b.emitIfStmt({ cond: valid, then: b.collectBodyInstrs(probe), else: [] });
}
