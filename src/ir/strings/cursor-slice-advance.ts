// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { stripParens } from "../../shared/binding-writes.js";
import { binary, propertyRead, thisRead } from "../analysis/property-patterns.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import { matchingVarBinding } from "../functions/function-hoisting.js";
import { speculativeReceiver, type SpeculativeHost } from "../functions/prepared-lane.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";

function matchingSize(first: ts.Expression, second: ts.Expression) {
  return (
    (ts.isIdentifier(first) && ts.isIdentifier(second) && first.text === second.text) ||
    (ts.isNumericLiteral(first) && ts.isNumericLiteral(second) && Number(first.text) === Number(second.text))
  );
}

/** Only a private function-local slice result may join a fast committed write
 * to the exact original suffix. The suffix is deliberately not specialized. */
export function planCursorSliceAdvance(stmts: readonly ts.Statement[]) {
  const [declare, advance, finish] = stmts;
  if (
    stmts.length !== 3 ||
    !declare ||
    !ts.isVariableStatement(declare) ||
    declare.declarationList.flags & ts.NodeFlags.BlockScoped ||
    declare.declarationList.declarations.length !== 1 ||
    !advance ||
    !ts.isExpressionStatement(advance) ||
    !finish ||
    !ts.isReturnStatement(finish) ||
    !finish.expression
  )
    return;
  const body = declare.parent;
  if (!ts.isBlock(body) || body.statements.length !== 3) return;
  const fn = body.parent;
  if (
    !(ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) ||
    fn.body !== body ||
    fn.asteriskToken ||
    fn.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) ||
    fn.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
  )
    return;
  const declaration = declare.declarationList.declarations[0]!;
  if (!ts.isIdentifier(declaration.name) || declaration.type || !declaration.initializer) return;
  const bindingName = declaration.name.text;
  if (fn.parameters.some(({ name }) => (name as ts.Identifier).text === bindingName)) return;
  const init = stripParens(declaration.initializer);
  if (!ts.isCallExpression(init) || init.questionDotToken || init.arguments.length !== 2) return;
  const method = propertyRead(init.expression);
  const input = method?.key === "slice" && thisRead(method.owner);
  const position = thisRead(init.arguments[0]);
  const end = binary(init.arguments[1], ts.SyntaxKind.PlusToken);
  if (!input || !position || input === position || !end || thisRead(end.left) !== position) return;
  const amount = stripParens(end.right);
  if (
    !ts.isNumericLiteral(amount) &&
    (!ts.isIdentifier(amount) || !fn.parameters.some(({ name }) => (name as ts.Identifier).text === amount.text))
  )
    return;
  const update = binary(advance.expression, ts.SyntaxKind.PlusEqualsToken);
  if (!update || thisRead(update.left) !== position || !matchingSize(amount, stripParens(update.right))) return;
  const result = stripParens(finish.expression);
  if (
    !ts.isCallExpression(result) ||
    result.questionDotToken ||
    result.arguments.length !== 2 ||
    !thisRead(result.expression)
  )
    return;
  const operand = stripParens(result.arguments[1]!);
  if (!ts.isIdentifier(operand) || operand.text !== declaration.name.text) return;
  return {
    name: bindingName,
    declaration,
    initializer: declaration.initializer,
    amount,
    input,
    position,
    advance,
  };
}

/** Whether the slice result can be a plain local: no storage of its name exists that another reader could see. */
function bindsLocally(
  { name, declaration }: NonNullable<ReturnType<typeof planCursorSliceAdvance>>,
  { scope, mutatedLets, moduleBindings, resolver }: CursorSliceHost,
) {
  return !(
    scope.has(name) ||
    mutatedLets.has(name) ||
    moduleBindings?.has(name) ||
    resolver?.ownsEvalVar?.(declaration) ||
    resolver?.ownsScriptVarProperty?.(declaration)
  );
}

interface CursorSliceHost extends SpeculativeHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: IrFromAstResolver;
  readonly scope: Map<string, ScopeBinding>;
  readonly mutatedLets: ReadonlySet<string>;
  readonly moduleBindings?: ReadonlyMap<string, unknown>;
}

/** Bind the slice and advance the cursor in one step. The return statement that follows is left to the caller. */
export function emitCursorSliceAdvance(
  stmts: readonly ts.Statement[],
  host: CursorSliceHost,
  lowering: {
    readonly operand: (expression: ts.Expression) => IrValueId;
    readonly statement: (statement: ts.Statement) => void;
  },
): boolean {
  const { builder: b, scope } = host;
  const receiver = host.objectEnvironment ? undefined : speculativeReceiver(host);
  if (receiver === undefined) return false;
  const plan = planCursorSliceAdvance(stmts);
  if (!plan) return false;
  const result = matchingVarBinding(plan.declaration, scope);
  const writable = result
    ? result.kind === "slot" && result.type.kind === "dynamic" && !result.i32Storage
    : bindsLocally(plan, host);
  if (!writable) return false;
  const literal = (text: string) => b.emitCoerceToExternref(b.emitStringConst(text));
  const amount = b.emitCoerceToExternref(lowering.operand(plan.amount));
  const slice = b.emitCall(
    irIntrinsicFuncRef("js.object.try-cursor-slice-advance"),
    [b.emitCoerceToExternref(receiver), literal(plan.input), literal(plan.position), amount],
    irVal({ kind: "externref" }),
  )!;
  const value = b.emitIfElseValue(
    b.emitRefIsNull(slice),
    () => {
      // The binding is private and the write expression never reads it.
      // Keep exactly the original slice and cursor update on a miss.
      const slow = lowering.operand(plan.initializer);
      lowering.statement(plan.advance);
      return slow;
    },
    () => b.emitBox(slice, irDynamic()),
    irDynamic(),
  );
  if (result?.kind === "slot") b.emitSlotWrite(result.slotIndex, value);
  else scope.set(plan.name, { kind: "local", value, type: irDynamic() });
  return true;
}
