// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#7354 Ty) Which provider resolves an identifier read, in from-ast's resolution order. The ONE authority for
 * that order: the identifier read lowers by switching on the answer, and every other question about a read (the
 * `typeof` of a name nothing resolves) asks the same function, so the two cannot drift. Pure: it emits nothing.
 */
import ts from "typescript";
import type { TypeFact, TypeOracle } from "../../checker/oracle.js";
import { isAmbientIntrinsicValueUse } from "../../shared/ambient-intrinsics.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { isEqualityOperator, isGlobalUndefinedIdentifier } from "../analysis/operand-admissibility.js";
import { immutableBindingOf } from "./const-binding-writes.js";
import { readsGlobalThisObject } from "../realm/builtin-global-binding.js";
import { isGlobalFunctionValueSite } from "../realm/global-function-values.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import {
  isObjectPrototypeName,
  nativeObjectPrototypeMethod,
  objectPrototypeMethodId,
  realmConstructorId,
} from "../program/builtin-prototype-keys.js";
import { IrInvariantError } from "../outcomes.js";
import type { IrFromAstResolver } from "../from-ast.js";
import type { FunctionValueLoweringPlans } from "../functions/function-object-lowering.js";

type ModuleBinding = NonNullable<ReturnType<NonNullable<IrFromAstResolver["resolveModuleBinding"]>>>;
type HostGlobal = NonNullable<ReturnType<NonNullable<IrFromAstResolver["getHostGlobalInfo"]>>>;
type TopLevelFunction = NonNullable<
  ReturnType<NonNullable<FunctionValueLoweringPlans["topLevelFunctionValues"]>["get"]>
>;

export type IdentifierRead<Binding> =
  | { readonly kind: "top-level-function"; readonly plan: TopLevelFunction }
  | { readonly kind: "scope"; readonly binding: Binding }
  | { readonly kind: "module-binding"; readonly binding: ModuleBinding }
  /**
   * A property of the global object, asked for when the read runs: a global direct eval's `var` (#7363), or (#8004) a
   * name nothing binds that code may create there (`builtin-global-binding.ts`'s `UnboundGlobalName`). (#9090)
   * `inherited`: only `Object.prototype` can hold it, so the read asks that object.
   */
  | { readonly kind: "global-object-property"; readonly typeofRead: boolean; readonly inherited?: true }
  | { readonly kind: "script-property" }
  /** (#7354 G1) A built-in function object the realm holds, by catalog id ({@link realmIntrinsicRead}). */
  | { readonly kind: "realm-intrinsic"; readonly id: string }
  /** (#7608) The unchanged `globalThis`: the realm's global object, as script-level `this` (#7609). */
  | { readonly kind: "global-object" }
  /** The global `undefined` as a value: the carrier's undefined (#7106 item 1). */
  | { readonly kind: "global-undefined" }
  /** `NaN` / `Infinity` (#7104, legacy's `identifiers.ts` arm). */
  | { readonly kind: "global-number"; readonly value: number }
  /** A host ambient global (`document`, …) through the declared-globals registry (#2856). */
  | { readonly kind: "host-global"; readonly global: HostGlobal; readonly certifiedDom: boolean }
  /** An ambient intrinsic as a value, read off the realm's global object (#7106). */
  | { readonly kind: "ambient-intrinsic" }
  /**
   * (#7354 Ty) A `typeof` operand no provider resolves, where the resolver states the name is absent from this
   * program's global environment: its `typeof` is "undefined" (§13.5.3, an unresolvable reference).
   */
  | { readonly kind: "absent-global" }
  | { readonly kind: "unresolvable-read" }
  | { readonly kind: "unresolved" };

export interface IdentifierReadContext<Binding> extends FunctionValueLoweringPlans {
  readonly scope: ReadonlyMap<string, Binding>;
  readonly resolver?: IrFromAstResolver;
  readonly oracle?: TypeOracle;
  readonly checker?: ts.TypeChecker;
  readonly funcName: string;
}

/**
 * (#7439) The builder's `isGlobalUndefinedIdentifier`: its own scope, and the compile's oracle, else the checker's
 * (the Prepared path hands the builder a checker and no oracle). With neither, the answer is `unknown`.
 */
export function isGlobalUndefinedRead(
  id: ts.Identifier,
  cx: Pick<IdentifierReadContext<unknown>, "scope" | "oracle" | "checker" | "resolver">,
): boolean {
  const oracle = cx.oracle ?? (cx.checker ? checkerOracleOf(cx.checker) : undefined);
  return (
    isGlobalUndefinedIdentifier(id, cx.scope, (node) =>
      cx.resolver?.isPristineBuiltinGlobal?.(node) ? "ambient" : (oracle?.undefinedReadOf(node) ?? "unknown"),
    ) ||
    // (#8660) The checker merges a Script's `var undefined` into the global symbol and answers `unknown`.
    (id.text === "undefined" &&
      !cx.scope.has(id.text) &&
      immutableBindingOf(id) === "global constant" &&
      (readsWithoutItsType(id) || UNTYPED.has(oracle?.typeFactOf(id).kind)))
  );
}

/** The facts of an `undefined` that no declaration of the program gives another type. */
const UNTYPED: ReadonlySet<TypeFact["kind"] | undefined> = new Set<TypeFact["kind"]>(["any", "undefined"]);

/**
 * (#8660) Whether no other expression takes its type from the read `id`: an operand of `typeof` or of an equality. A
 * `var undefined = 1` types every other read, and what is inferred from it (a function's result), as a number.
 */
function readsWithoutItsType(id: ts.Identifier): boolean {
  const parent = outermostExpression(id).parent;
  return (
    ts.isTypeOfExpression(parent) || (ts.isBinaryExpression(parent) && isEqualityOperator(parent.operatorToken.kind))
  );
}

export function classifyIdentifierRead<Binding>(
  expr: ts.Identifier,
  cx: IdentifierReadContext<Binding>,
): IdentifierRead<Binding> {
  const plan = cx.topLevelFunctionValues?.get(expr);
  if (plan) return { kind: "top-level-function", plan };
  const binding = cx.scope.get(expr.text);
  // Scope bindings take priority: a local named `document` or `undefined` shadows the global.
  if (binding !== undefined) return { kind: "scope", binding };
  const resolver = cx.resolver;
  if (resolver?.readsEvalGlobalProperty?.(expr))
    return { kind: "global-object-property", typeofRead: isTypeofOperand(expr) };
  if (resolver?.readsScriptVarProperty?.(expr)) return { kind: "script-property" };
  const moduleBinding = resolver?.resolveModuleBinding?.(expr);
  if (moduleBinding) return { kind: "module-binding", binding: moduleBinding };
  if (resolver?.isPristineBuiltinGlobal && readsGlobalThisObject(expr, resolver.isPristineBuiltinGlobal))
    return { kind: "global-object" };
  if (readsGlobalFunction(expr, resolver)) return { kind: "global-object-property", typeofRead: isTypeofOperand(expr) };
  const intrinsic = realmIntrinsicRead(expr, resolver);
  if (intrinsic !== undefined) return { kind: "realm-intrinsic", id: intrinsic };
  // Selector-admitted on the dynamic host-free lanes only.
  if (isGlobalUndefinedRead(expr, cx) && resolver?.stringIsExternref?.() !== true) return { kind: "global-undefined" };
  if (expr.text === "NaN" || expr.text === "Infinity")
    return { kind: "global-number", value: expr.text === "NaN" ? NaN : Infinity };
  const dom = resolver?.standaloneDomOperation?.(expr);
  const global = resolver?.getHostGlobalInfo?.(expr.text);
  if (dom?.kind === "global-get" && !global)
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "build",
      `ir/from-ast: certified DOM global ${expr.text} has no prepared import (${cx.funcName})`,
    );
  if (global)
    return {
      kind: "host-global",
      global,
      certifiedDom: dom?.kind === "global-get" && dom.identifier === expr && dom.importName === global.importName,
    };
  if (isAmbientIntrinsicValueUse(expr, (node) => resolver?.isLibOnlyBinding?.(node) === true, resolver))
    return { kind: "ambient-intrinsic" };
  const unbound = resolver?.unboundGlobalName?.(expr);
  if (unbound === "global-object") return { kind: "global-object-property", typeofRead: isTypeofOperand(expr) };
  if (readsInheritedGlobal(expr, resolver))
    return { kind: "global-object-property", typeofRead: isTypeofOperand(expr), inherited: true };
  if (unbound === "absent") {
    if (isTypeofOperand(expr)) return { kind: "absent-global" };
    if (resolver?.createsFunctionObjects?.()) return { kind: "unresolvable-read" };
  }
  return { kind: "unresolved" };
}

/**
 * Whether a write of `expr`, which no scope binds, stores into the global object's property of its name, where a read
 * of it finds the store: a Script's property, or (#9370) a name every read asks the global object for, as a built-in's
 * the program replaces (`Object = 12`, §9.1.1.4.5 SetMutableBinding of the object record).
 */
export const writesScriptProperty = (
  expr: ts.Identifier,
  resolver: Pick<IrFromAstResolver, "readsScriptVarProperty" | "unboundGlobalName"> | undefined,
): boolean =>
  resolver?.readsScriptVarProperty?.(expr) === true || resolver?.unboundGlobalName?.(expr) === "global-object";

/**
 * (#7354 G1) The catalog id of the built-in object `expr` reads, on the lane where closures are function objects: a
 * realm constructor (an Error constructor, (#7350 B3a) `String`, `Number`, `Boolean`) or (#7709) a realm plain object
 * the program holds (`Math`, `console`), named by the unchanged global (`builtin-global-binding.ts`), or (#7586) a
 * native `Object.prototype` method the global object inherits unchanged (`"object-prototype"`), the same function
 * object a member read of it answers (`dynamic-member-reads.ts`). Its value is the realm's (`js.object.intrinsic`), so
 * a read of a shadowed or written name never reaches here.
 */
export function realmIntrinsicRead(
  expr: ts.Identifier,
  resolver:
    | Pick<
        IrFromAstResolver,
        "createsFunctionObjects" | "isPristineBuiltinGlobal" | "heldRealmObject" | "unboundGlobalName"
      >
    | undefined,
): string | undefined {
  if (resolver?.createsFunctionObjects?.() !== true) return undefined;
  const id = resolver.heldRealmObject?.(expr.text) ?? realmConstructorId(expr.text)?.id;
  if (id !== undefined) return resolver.isPristineBuiltinGlobal?.(expr) === true ? id : undefined;
  const method = nativeObjectPrototypeMethod(expr.text);
  return method !== undefined && inheritedGlobalRead(expr, resolver) === "intrinsic"
    ? objectPrototypeMethodId(method)
    : undefined;
}

/**
 * (#7586, #9090) How `expr`, a name nothing binds, reads a property of `Object.prototype`: the built-in `"intrinsic"`, or
 * the `"property"` of that object where the program may replace it or only the Object family holds it.
 */
function inheritedGlobalRead(
  expr: ts.Identifier,
  resolver: Pick<IrFromAstResolver, "unboundGlobalName">,
): "intrinsic" | "property" | undefined {
  if (!isObjectPrototypeName(expr.text)) return undefined;
  const unbound = resolver.unboundGlobalName?.(expr);
  if (unbound === "object-prototype" && nativeObjectPrototypeMethod(expr.text) !== undefined) return "intrinsic";
  return unbound === "object-prototype" || unbound === "object-prototype-property" ? "property" : undefined;
}

/** (#9090) Whether `expr` reads a property the global object inherits off `Object.prototype` when it runs. */
export const readsInheritedGlobal = (expr: ts.Identifier, resolver: IrFromAstResolver | undefined): boolean =>
  resolver?.createsFunctionObjects?.() === true && inheritedGlobalRead(expr, resolver) === "property";

// Keep direct calls on their dedicated lowering path, especially direct eval.
export function readsGlobalFunction(expr: ts.Identifier, resolver: IrFromAstResolver | undefined): boolean {
  return (
    resolver?.createsFunctionObjects?.() === true &&
    isGlobalFunctionValueSite(expr) &&
    resolver.isPristineBuiltinGlobal?.(expr) === true
  );
}

/** Whether a read of a name no binding holds answers the carrier: an unresolvable one's throw, the global object. */
export function readsGlobalCarrier<Binding>(expr: ts.Identifier, cx: IdentifierReadContext<Binding>): boolean {
  const { kind } = classifyIdentifierRead(expr, cx);
  return kind === "unresolvable-read" || kind === "global-object";
}

/** The build-time `typeof` answer for an absent global, from the same classification the read uses. */
export function absentGlobalTypeof<Binding>(
  expr: ts.Identifier,
  cx: IdentifierReadContext<Binding>,
): "undefined" | undefined {
  return classifyIdentifierRead(expr, cx).kind === "absent-global" ? "undefined" : undefined;
}

/** `expr` with the parentheses and type assertions around it. */
function outermostExpression(expr: ts.Identifier): ts.Expression {
  let node: ts.Expression = expr;
  while (ts.isExpression(node.parent) && skipOuterExpressions(node.parent) === expr) node = node.parent;
  return node;
}

export const isTypeofOperand = (expr: ts.Identifier): boolean =>
  ts.isTypeOfExpression(outermostExpression(expr).parent);

/**
 * Why a read of `identifier` has no binding. (#7354 Fa) A closure reading a local of its enclosing function that
 * is declared after the closure is created names that: the hoisted binding exists in JavaScript, but the closure
 * captures only what is bound where it is created.
 */
export function unboundIdentifierDetail(
  identifier: ts.Identifier,
  checker: ts.TypeChecker | undefined,
  funcName: string,
): string {
  const declaration = checker?.getSymbolAtLocation(identifier)?.valueDeclaration;
  const closure = ts.findAncestor(identifier, ts.isFunctionLike);
  const home = declaration && ts.isVariableDeclaration(declaration) && ts.findAncestor(declaration, ts.isFunctionLike);
  return closure && home && home !== closure && declaration.pos >= closure.end
    ? `closure ${funcName} reads "${identifier.text}", a local of its enclosing function declared after the closure is created`
    : `identifier "${identifier.text}" is not in scope in ${funcName}`;
}
