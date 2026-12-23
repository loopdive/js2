// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The sites of the literal dynamic-code relation (`literal-dynamic-code.ts`), lowered. Admission already refused the
 * program unless every site lowers (`literalDynamicCodeSiteRefusal`), so each arm only emits its site: an eval runs
 * the called script that holds its text, a `Function` site makes a fresh function object of its source's declaration.
 */
import type { IrFuncRef } from "../core/value-references.js";
import { ts } from "../../ts-api.js";
import {
  emitSourceCallableObject,
  type FunctionValueHost,
  type SourceCallableUnit,
} from "../functions/function-declaration-values.js";
import type { LocalEvalVar } from "./local-eval-var.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import {
  type FunctionObjectLoweringHost,
  lowerReceiverCall,
  lowerRealmIntrinsicRead,
  lowerUnresolvableRead,
  throwRealmError,
} from "../functions/function-object-lowering.js";

export interface LiteralDynamicCodeResolver {
  guardFunctionCall?(site: ts.CallExpression): boolean;
  literalLocalEvalVar?(call: ts.CallExpression): LocalEvalVar | undefined;
  /** The authenticated eval entry for the live bindings read from this caller. */
  literalCallerEval?(
    call: ts.CallExpression,
  ): { callee: IrFuncRef; returnType: IrType | null; inputs: readonly ts.Identifier[] } | undefined;
  /**
   * (#7363 A2) The module-init of the called script that holds this direct eval's literal text
   * (`literal-dynamic-code.ts`): `null` when the text runs nothing, its completion then undefined; undefined when the
   * call has no such script.
   */
  literalEvalCalledInit?(call: ts.CallExpression):
    | {
        init: IrFuncRef | null;
        completion: boolean;
        tdz?: boolean;
        varNames?: readonly string[];
        functions?: readonly { name: string; value: SourceCallableUnit }[];
      }
    | undefined;
  /** (#8280) Global eval cannot install a function on a restricted property. */
  literalEvalTypeError?(site: ts.CallExpression): boolean;
  /**
   * (#8134, #8141) The message of the SyntaxError this eval or `Function` site throws for its literal text, which has
   * a static one (`literal-dynamic-code.ts`); undefined when it has none.
   */
  literalSyntaxError?(site: ts.CallExpression | ts.NewExpression): string | undefined;
  /** (#7487) The declaration unit of this literal `Function` site's source (`literal-dynamic-code.ts`); else none. */
  literalFunctionUnit?(site: ts.CallExpression | ts.NewExpression): SourceCallableUnit | undefined;
}

/** The slice of the lowering context a site is lowered in. */
export interface LiteralDynamicCodeHost extends FunctionValueHost {
  readonly scope: Map<string, ScopeBinding>;
  readonly resolver?: Pick<
    IrFromAstResolver,
    | "guardFunctionCall"
    | "literalLocalEvalVar"
    | "literalCallerEval"
    | "literalEvalCalledInit"
    | "literalEvalTypeError"
    | "literalSyntaxError"
    | "literalFunctionUnit"
    | "closureCodeStrictness"
  >;
}

/** A site of the relation, lowered; undefined when the node is none. A `new` is only ever a `Function` site. */
export function lowerLiteralDynamicCodeSite(site: ts.NewExpression, cx: LiteralDynamicCodeHost): IrValueId | undefined;
export function lowerLiteralDynamicCodeSite(
  site: ts.CallExpression,
  cx: LiteralDynamicCodeHost,
  host: () => FunctionObjectLoweringHost,
): IrValueId | null | undefined;
export function lowerLiteralDynamicCodeSite(
  site: ts.CallExpression | ts.NewExpression,
  cx: LiteralDynamicCodeHost,
  host?: () => FunctionObjectLoweringHost,
): IrValueId | null | undefined {
  // (#7363) The eval's text, a function of the program called with its caller's current parameter values.
  const callerEval = host && ts.isCallExpression(site) ? cx.resolver?.literalCallerEval?.(site) : undefined;
  if (callerEval) {
    cx.builder.emitCall(callerEval.callee, callerEval.inputs.map(host!().lowerExpression), callerEval.returnType);
    return null;
  }
  // (#8134, #8141) PerformEval or CreateDynamicFunction rejects the text before running it; the literal arguments
  // evaluate nothing.
  const syntaxError = cx.resolver?.literalSyntaxError?.(site);
  if (syntaxError !== undefined) return throwRealmError("%SyntaxError%", syntaxError, cx.builder);
  if (ts.isCallExpression(site) && cx.resolver?.literalEvalTypeError?.(site))
    return throwRealmError("%TypeError%", "Cannot declare global function", cx.builder);
  const fresh = ts.isCallExpression(site) ? cx.resolver?.literalLocalEvalVar?.(site) : undefined;
  if (fresh) {
    const type = irDynamic();
    const undef = cx.builder.emitDynUndefined();
    const v =
      fresh.initial === undefined
        ? undef
        : cx.builder.emitBox(cx.builder.emitConst({ kind: "f64", value: fresh.initial }, irVal({ kind: "f64" })), type);
    const cell = cx.builder.emitRefCellNew(v, type);
    cx.scope.set(fresh.name, { kind: "local", value: cell, type: { kind: "boxed", inner: type } });
    return undef;
  }
  const evaluationSite = ts.isCallExpression(site) ? cx.resolver?.literalEvalCalledInit?.(site) : undefined;
  // (#7363 A4) The eval's text, a called script of the program; `null` when the text runs nothing.
  if (evaluationSite) {
    if (evaluationSite.tdz)
      return throwRealmError("%ReferenceError%", "Cannot access binding before initialization", cx.builder);
    const { init, completion } = evaluationSite;
    for (const { name, value } of evaluationSite.functions ?? []) {
      const { key, target } = globalBindingProperty(cx.builder, name);
      defineEvalGlobal(cx.builder, target, key, emitSourceCallableObject(cx, value, name));
    }
    for (const name of evaluationSite.varNames ?? []) declareEvalGlobalVar(cx.builder, name);
    if (init) return cx.builder.emitCall(init, [], completion ? irDynamic() : null);
    return completion ? cx.builder.emitDynUndefined() : null;
  }
  // (#7487) CreateDynamicFunction's function object, named "anonymous"; a fresh one each time the site runs.
  const unit = cx.resolver?.literalFunctionUnit?.(site);
  if (!unit) return undefined;
  const create = () => emitSourceCallableObject(cx, unit, "anonymous");
  if (!host || !ts.isCallExpression(site) || !cx.resolver?.guardFunctionCall?.(site)) return create();

  // A nested call can run repeatedly with different global bindings. Resolve
  // once, before the arguments, and invoke a replacement with undefined this.
  const b = cx.builder;
  const target = b.emitDynGlobalObject();
  const key = b.emitCoerceToExternref(b.emitStringConst("Function"));
  const fn = readGlobalProperty(b, "Function", false, target, key);
  const original = lowerRealmIntrinsicRead("%Function%", b);
  const match = b.emitDynEq(fn, original, { loose: false, negate: false });
  return b.emitIfElseValue(match, create, () => lowerReceiverCall(site, fn, b.emitDynUndefined(), host()), irDynamic());
}

function callObjectIntrinsic(
  builder: IrFunctionBuilder,
  feature: string,
  args: readonly IrValueId[],
  result: IrType,
): IrValueId {
  const value = builder.emitCall(irIntrinsicFuncRef(feature), args, result);
  if (value === null) throw Error(feature + " must return a value");
  return value;
}
export function globalBindingProperty(
  builder: IrFunctionBuilder,
  name: string,
  type: IrType = irVal({ kind: "externref" }),
) {
  const key = builder.emitCoerceToExternref(builder.emitStringConst(name));
  const target = callObjectIntrinsic(builder, "js.object.global-binding-object", [key], type);
  return { key, target };
}
function hasOwn(builder: IrFunctionBuilder, target: IrValueId, key: IrValueId) {
  const mode = builder.emitConst({ kind: "i32", value: 0 }, irVal({ kind: "i32" }));
  return callObjectIntrinsic(builder, "js.object.has-own", [target, key, mode], irBool());
}
/** Eval-owned properties are either absent or writable, enumerable and configurable
 * data properties of an earlier closed eval. Admission proves this before lowering. */
function defineEvalGlobal(builder: IrFunctionBuilder, target: IrValueId, key: IrValueId, value: IrValueId): void {
  emitDefineDataProperty(builder, target, key, value, FULL_DATA_DESCRIPTOR);
}
/** CreateGlobalVarBinding(name, true) preserves a binding created by an earlier call. */
function declareEvalGlobalVar(builder: IrFunctionBuilder, name: string): void {
  const { key, target } = globalBindingProperty(builder, name);
  const exists = hasOwn(builder, target, key);
  builder.emitIfStmt({
    cond: exists,
    then: [],
    else: builder.collectBodyInstrs(() => {
      defineEvalGlobal(builder, target, key, builder.emitDynUndefined());
    }),
  });
}
/**
 * A read of the global binding `name` through the global object: an eval's `var`, or (#8004) a name nothing binds.
 * §9.1.1.2.1 the object record's HasBinding is HasProperty, so a key `Object.prototype` holds resolves too; where
 * none does, `typeof` is "undefined" and any other read throws a ReferenceError.
 */
export function readEvalGlobalVar(builder: IrFunctionBuilder, name: string, typeofRead: boolean): IrValueId {
  const { key, target } = globalBindingProperty(builder, name);
  return readGlobalProperty(builder, name, typeofRead, target, key);
}

function readGlobalProperty(
  builder: IrFunctionBuilder,
  name: string,
  typeofRead: boolean,
  target: IrValueId,
  key: IrValueId,
): IrValueId {
  const exists = callObjectIntrinsic(builder, "js.object.has", [target, key], irBool());
  return builder.emitIfElseValue(
    exists,
    () => callObjectIntrinsic(builder, "js.object.get", [target, key, target], irDynamic()),
    () => (typeofRead ? builder.emitDynUndefined() : lowerUnresolvableRead(name, builder)),
    irDynamic(),
  );
}
export function setEvalGlobalVar(builder: IrFunctionBuilder, name: string, value: IrValueId): void {
  const { key, target } = globalBindingProperty(builder, name);
  callObjectIntrinsic(builder, "js.object.set", [target, key, value, target], irBool());
}
