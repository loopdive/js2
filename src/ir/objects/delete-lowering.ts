// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IdentifierRead } from "../bindings/identifier-read.js";
import type { IrFromAstResolver } from "../from-ast.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { scriptProperty } from "../realm/script-property-reference.js";

const IR_BOOL = irBool();

interface DeleteLoweringHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver: IrFromAstResolver | undefined;
  readonly funcName: string;
  readonly lowerExpression: (expression: ts.Expression) => IrValueId;
  readonly lowerDiscarded: (expression: ts.Expression) => void;
  readonly lowerIndexedArgument: (expression: ts.ElementAccessExpression) => IrValueId | undefined;
  readonly lowerKey: (expression: ts.Expression) => IrValueId;
  readonly boxReceiver: (receiver: IrValueId, source: ts.Expression) => IrValueId;
  /** (#8587) The [[Delete]] `symbol` of the member an optional chain ends at, where the lane lowers chains. */
  readonly lowerChainDelete: (chain: ts.OptionalChain, symbol: string) => IrValueId | undefined;
  readonly classifyIdentifier: (name: ts.Identifier) => IdentifierRead<{ readonly kind: string }>;
}

/** Lower the reference of a delete before applying the lane's failure mode. */
export function lowerDelete(expr: ts.DeleteExpression, cx: DeleteLoweringHost): IrValueId {
  return (
    lowerReferencelessDelete(expr, cx) ??
    lowerDynamicDelete(expr, cx) ??
    demoteToLegacy("body-shape-rejected", `ir/from-ast: delete has no IR lowering in ${cx.funcName}`)
  );
}

/**
 * (#7106 propertyHelper) `delete <dyn>.name` / `delete <dyn>[key]` on a
 * dynamic receiver: the receiver and the (boxed) key as carriers, then the
 * site's runtime wrapper — legacy's generic externref delete arm
 * (`codegen/ir-dynamic-delete.ts`), or (#7471) on the Prepared path the
 * realm's [[Delete]] (`dynamic-member-access.ts`). Returns the delete's
 * boolean, or null when the operand is not that shape (`lowerDelete` demotes).
 */
function lowerDynamicDelete(expr: ts.DeleteExpression, cx: DeleteLoweringHost): IrValueId | null {
  const operand = skipOuterExpressions(expr.expression);
  const symbol = cx.resolver?.dynamicDeleteSymbol?.(expr);
  if (symbol === undefined) return null;
  // Every link after a `?.` belongs to the chain (`delete o?.a.b`): a nullish `o` skips the key and answers `true`.
  if (ts.isOptionalChain(operand)) return cx.lowerChainDelete(operand, symbol) ?? null;
  let keyExpr: ts.Expression | undefined;
  let keyName: string | undefined;
  if (ts.isPropertyAccessExpression(operand) && ts.isIdentifier(operand.name)) {
    keyName = operand.name.text;
  } else if (ts.isElementAccessExpression(operand)) {
    const indexed = cx.lowerIndexedArgument(operand);
    if (indexed !== undefined) return indexed;
    keyExpr = operand.argumentExpression;
  } else {
    return null;
  }
  const lowered = cx.lowerExpression(operand.expression);
  const receiver =
    cx.resolver?.dynamicDeleteBoxesExternref?.() === true ? cx.boxReceiver(lowered, operand.expression) : lowered;
  if (cx.builder.typeOf(receiver).kind !== "dynamic") return null;
  const key =
    keyName !== undefined
      ? cx.builder.emitBox(cx.builder.emitStringConst(keyName), irDynamic(JS_TAG_IDS.String))
      : cx.lowerKey(keyExpr!);
  return cx.builder.emitCall(irRuntimeFuncRef(symbol), [receiver, key], irVal({ kind: "i32", boolean: true }));
}

/**
 * (#7471) `delete` of an operand that is no property reference (§13.5.1.2), reached only on the Prepared path (the
 * ordinary selector refuses it, `expr-delete-no-ir-lowering`). A name a function or the script declares is a
 * declarative binding, or a script `var` / function the global object holds non-configurable: `false`, the name
 * unevaluated (steps 3–4; strict code rejects the form early), as (#8660) `NaN`, `Infinity` and `undefined` are. Any
 * other expression is evaluated and answers `true` (step 2). A `with` binding (an object environment's, whose
 * [[Delete]] can remove it) refuses by name. (#8403) A name nothing binds is `true` (step 3.a, an unresolvable
 * reference); (#7372 slice 3) a name only a write creates, or one code may create unseen, is the global object's
 * DeleteBinding ({@link lowerCreatedGlobalDelete}). Returns null for a property reference.
 */
function lowerReferencelessDelete(expr: ts.DeleteExpression, cx: DeleteLoweringHost): IrValueId | null {
  const operand = skipOuterExpressions(expr.expression);
  if (ts.isPropertyAccessExpression(operand) || ts.isElementAccessExpression(operand)) return null;
  if (!ts.isIdentifier(operand)) {
    cx.lowerDiscarded(expr.expression);
    return cx.builder.emitConst({ kind: "bool", value: true }, IR_BOOL);
  }
  const read = cx.classifyIdentifier(operand);
  // (#8403) §13.5.1.2 step 3.a: a reference nothing resolves deletes as `true`, the global object unasked.
  if (read.kind === "unresolvable-read") return cx.builder.emitConst({ kind: "bool", value: true }, IR_BOOL);
  if (
    (read.kind === "script-property" && cx.resolver?.scriptPropertyMayBeAbsent?.(operand)) ||
    read.kind === "global-object-property"
  )
    return lowerCreatedGlobalDelete(expr, operand, cx);
  if (read.kind === "scope" && read.binding.kind === "withField")
    demoteToLegacy("body-shape-rejected", `ir/from-ast: delete of a with-scope binding in ${cx.funcName}`);
  // An unshadowed `arguments` inside a non-arrow function is that function's own binding.
  const ownArguments =
    operand.text === "arguments" &&
    ts.findAncestor(operand, (node) => ts.isFunctionLike(node) && !ts.isArrowFunction(node)) !== undefined;
  if (
    read.kind !== "scope" &&
    read.kind !== "module-binding" &&
    read.kind !== "script-property" &&
    read.kind !== "top-level-function" &&
    read.kind !== "global-number" &&
    read.kind !== "global-undefined" &&
    !ownArguments
  )
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: delete of "${operand.text}", which names no binding this lowering resolves, in ${cx.funcName}`,
    );
  return cx.builder.emitConst({ kind: "bool", value: false }, IR_BOOL);
}

/**
 * (#7372 slice 3) `delete x` of a name only a sloppy write creates, or (#8403) of a name nothing binds that code
 * may create on the global object (#8004): the global object Environment Record's DeleteBinding (§9.1.1.4.7), the
 * [[Delete]] of its configurable property, `true` while it is absent.
 */
function lowerCreatedGlobalDelete(expr: ts.DeleteExpression, name: ts.Identifier, cx: DeleteLoweringHost): IrValueId {
  const symbol = cx.resolver?.dynamicDeleteSymbol?.(expr);
  if (symbol === undefined)
    demoteToLegacy("body-shape-rejected", `ir/from-ast: delete of "${name.text}" has no [[Delete]] in ${cx.funcName}`);
  const { target, key } = scriptProperty(name.text, cx);
  return cx.builder.emitCall(irRuntimeFuncRef(symbol), [target, key], irVal({ kind: "i32", boolean: true }))!;
}

/**
 * (#7106 propertyHelper) A dropped `delete <dyn>[key];`. The selector admits
 * exactly `dynamicDeleteStatementOperand`, in top-level AND nested bodies, so
 * both statement dispatchers (`lowerStatementListPrefix` and `lowerStmt`) consult
 * this before demoting; `lowerExpr`'s delete arm does the lowering. Returns
 * false when the statement is not a delete.
 */
export function lowerDeleteStatement(expression: ts.Expression, discard: (expression: ts.Expression) => void): boolean {
  let dropped: ts.Expression = expression;
  while (ts.isParenthesizedExpression(dropped)) dropped = dropped.expression;
  if (!ts.isDeleteExpression(dropped)) return false;
  discard(expression);
  return true;
}
