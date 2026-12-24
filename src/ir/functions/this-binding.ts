// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#7106 S3c, #7354 C2, #7609) The `this` from-ast lowers (ResolveThisBinding, §9.4.4). A function that reads its own
 * `this` binds the receiver its caller installed, once at entry (OrdinaryCallBindThis, `bindEntryThis`); a class
 * method's is its `__self` parameter, which the integration loop binds. (#7609) At script level, in strict and sloppy
 * code alike, it is the global Environment Record's [[GlobalThisValue]]. Module code binds it to undefined.
 *
 * (#7844) Beside it, the function Environment Record's other field (§9.1.1.3): [[NewTarget]], which on the Prepared
 * lane only a function with [[Construct]] that reads it (`isNewTargetObserver`) binds. A function with a `__self` of
 * its own (a function expression, a nested declaration) takes [[Construct]]'s record at entry (`enterClosure`); one
 * without (a top-level declaration's unit, a class constructor's) receives its trampoline's take as a leading
 * parameter (`newTargetParameter`), a derived class's constructor in its frame (`derived-constructors.ts`), and a
 * direct call passes `undefined`. Every other function's `new.target` is `undefined`.
 */
import {
  functionLikeReferencesOwnThis,
  isReceiverBindingFunction,
  ownThisBinder,
} from "../../shared/body-references-own-this.js";
import { isModuleSourceFile } from "../../shared/is-strict-function.js";
import {
  NEW_TARGET,
  isFunctionConstructor,
  isNewTargetMeta,
  isNewTargetObserver,
  referencesOwnNewTarget,
} from "../../shared/new-target-reads.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { IR_CLOSURE_TAKE_NEW_TARGET } from "../core/closure-invocation-callables.js";
import { isDerivedConstructor, isInitializerElement } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import { onPreparedDynamicLane, type LaneResolver } from "./function-object-lowering.js";
import { irDynamic, type IrType, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { demoteToLegacy, IrInvariantError } from "../outcomes.js";
import { classInitializerParameters, type ClassInitializer } from "../classes/class-initializer-units.js";
import { classRecordParameter, takesClassRecord } from "../classes/class-record.js";
import {
  derivedFrameParameters,
  derivedThisRecord,
  derivedThisRead,
  THIS_BINDINGS,
  type FrameScope,
} from "../classes/derived-constructors.js";

interface LocalThis {
  readonly kind: "local";
  readonly value: IrValueId;
  readonly type: IrType;
}

/** OrdinaryCallBindThis: `this` bound once at entry through `dyn.current_this`, read with `strict`'s rule. */
export function bindEntryThis(
  scope: { set(name: "this", binding: LocalThis): unknown },
  builder: IrFunctionBuilder,
  strict: boolean,
): void {
  scope.set("this", { kind: "local", value: builder.emitDynCurrentThis(strict), type: irDynamic() });
}

/**
 * The environment-record fields (§9.1.1.3) an arrow reads from its function's, which it captures like a binding
 * (`analyseClosureCaptures`): `this`, (#8901) in a derived constructor the record of its binding, and (#7844)
 * `new.target` where that function binds one.
 */
export function arrowInheritedBindings(fn: ts.ArrowFunction): readonly string[] {
  const names: string[] = [];
  if (functionLikeReferencesOwnThis(fn)) names.push(...THIS_BINDINGS);
  if (referencesOwnNewTarget(fn)) names.push(NEW_TARGET);
  return names;
}

type EntryScope = { set(name: string, binding: LocalThis): unknown };

/**
 * (#7844) Whether `fn`'s unit takes its `new.target` as a leading parameter: on the Prepared lane (`lane`), an
 * observer without a `__self` of its own, a top-level function declaration or a class constructor, but no derived one,
 * whose frame holds it (`derived-constructors.ts`). The one ABI rule its contract (`newTargetContract`), its lowering
 * (`leadingEnvironment`) and its presentation read.
 */
export function newTargetParameter(fn: ts.Node, lane: boolean): boolean {
  if (!lane || !isNewTargetObserver(fn)) return false;
  return ts.isConstructorDeclaration(fn) ? !isDerivedConstructor(fn) : ts.isSourceFile(fn.parent);
}

/** (#7844) The part of `fn`'s unit contract {@link newTargetParameter} decides (`IrDirectCallSignature`). */
export function newTargetContract(fn: ts.Node, lane: boolean): { readonly leadingNewTarget?: true } {
  return newTargetParameter(fn, lane) ? { leadingNewTarget: true } : {};
}

/**
 * A unit's leading environment parameters, which come first, before any other: the scope entries that bind them, which
 * a function's scope starts with. (#7844) Its `new.target`, where it has one; (#8167) a derived constructor's frame;
 * (#8336) an initializer unit's receiver and its class's record; (#8385) any other unit's class record, where it takes
 * one.
 */
export function leadingEnvironment(
  fn: ts.Node,
  { resolver, classInitializer }: { readonly resolver?: LaneResolver; readonly classInitializer?: ClassInitializer },
  builder: IrFunctionBuilder,
  derivedFrame: boolean,
): readonly (readonly [string, LocalThis])[] {
  const lane = onPreparedDynamicLane(resolver);
  const newTarget = (): LocalThis => ({
    kind: "local",
    value: builder.addParam("__new_target", irDynamic()),
    type: irDynamic(),
  });
  return [
    ...(newTargetParameter(fn, lane) ? [[NEW_TARGET, newTarget()] as const] : []),
    ...(derivedFrame ? derivedFrameParameters(builder, fn as ts.ConstructorDeclaration) : []),
    ...(classInitializer ? classInitializerParameters(classInitializer, builder) : []),
    ...(takesClassRecord(fn, lane) ? [classRecordParameter(fn.parent as ts.ClassLikeDeclaration, builder)] : []),
  ];
}

/**
 * A closure's entry: OrdinaryCallBindThis where it reads its own `this` (`thisStrict`), and (#7844) on the Prepared
 * lane, for an observer, the take of [[Construct]]'s record of its own function object (a closure has its `__self`);
 * (#8329) a class constructor's closure is not its class's function object, and receives the take as its unit would.
 * `at` places the entry's code (its source-map site); a closure that binds neither emits none.
 */
export function enterClosure(
  fn: ts.Node,
  self: IrValueId,
  thisStrict: boolean | undefined,
  resolver: LaneResolver,
  scope: EntryScope,
  builder: IrFunctionBuilder,
  at: (emit: () => void) => void,
): void {
  const lane = onPreparedDynamicLane(resolver);
  const takes = lane && isNewTargetObserver(fn) && !ts.isConstructorDeclaration(fn);
  if (thisStrict === undefined && !takes) return;
  at(() => {
    if (thisStrict !== undefined) bindEntryThis(scope, builder, thisStrict);
    if (takes) scope.set(NEW_TARGET, { kind: "local", value: takeNewTarget(builder, self), type: irDynamic() });
  });
}

/** (#7844) A direct call's arguments: `undefined` first for a callee whose unit leads with `new.target`. */
export function callArgs(
  signature: { readonly leadingNewTarget?: true },
  args: IrValueId[],
  builder: IrFunctionBuilder,
): IrValueId[] {
  return signature.leadingNewTarget ? [builder.emitDynUndefined(JS_TAG_IDS.Undefined), ...args] : args;
}

/**
 * (#7844) The take of [[Construct]]'s record (`js.closure.take-new-target`) by the function object `self` is: the
 * callee where the record is this object, else `undefined`; the record is cleared either way.
 */
export function takeNewTarget(builder: IrFunctionBuilder, self: IrValueId): IrValueId {
  const type = builder.typeOf(self);
  // invariant (producer-promise): callers pass a lifted closure's own `__self` — #4502.
  if (type.kind !== "closure") throw new Error("ir/this-binding: the take of new.target needs its own closure");
  const own = builder.emitCoerceToExternref(builder.emitCallablePack(self, type.signature));
  return builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_TAKE_NEW_TARGET), [own], irDynamic())!;
}

/**
 * (#7687) A `this` that `bindEntryThis` binds, the dynamic receiver: a function declaration's or function
 * expression's own, or one an arrow inherits from it. A class member's is its typed `__self`; an object-literal
 * method's or accessor's, and the script's, are not claimed here.
 */
export function isAmbientThis(node: ts.Expression): boolean {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return false;
  const binder = ts.findAncestor(node, (ancestor) => isReceiverBindingFunction(ancestor) || ts.isClassLike(ancestor));
  return binder !== undefined && (ts.isFunctionExpression(binder) || ts.isFunctionDeclaration(binder));
}

export type TopLevelThisPlan = (node: ts.Node) => "script" | "module" | "undetermined" | undefined;

export type SourceGoalPlan = (source: ts.SourceFile) => "script" | "module" | "undetermined";

/** Use the entry's explicit goal, or the source's own module evidence. */
export function planSourceGoal(
  entry?: ts.SourceFile,
  entryGoal?: "script" | "module",
  startupSources: readonly ts.SourceFile[] = [],
): SourceGoalPlan {
  const ambiguous = startupSources.length > 1 ? new Set(startupSources) : undefined;
  return (source) => {
    if (source === entry && entryGoal !== undefined) return entryGoal;
    if (isModuleSourceFile(source)) return "module";
    // A markerless graph member could be a side-effect-only module or a separate script.
    return source !== entry && ambiguous?.has(source) ? "undetermined" : "script";
  };
}

/**
 * The goal of the source whose top-level `this` `node` is; undefined for any other node. (#8813) In a function whose
 * receiver is always `undefined` (`undefinedReceiver`), `this` is what it is at a module's top level.
 */
export function planTopLevelThis(
  sourceGoal: SourceGoalPlan = planSourceGoal(),
  undefinedReceiver: (code: ts.Node) => boolean = () => false,
): TopLevelThisPlan {
  return (node) => {
    if (node.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
    const binder = ownThisBinder(node);
    if (binder === undefined) return undefined;
    if (ts.isSourceFile(binder)) return sourceGoal(binder);
    return undefinedReceiver(binder) ? "module" : undefined;
  };
}

/**
 * The value of a read of the function Environment Record's fields (§9.1.1.3): `this`, or (#7844) on the Prepared lane
 * `new.target`; `undefined` for any other expression (off the lane the generic fallthrough keeps `new.target` the
 * legacy compiler's). `new.target` is the binding its function's entry made, or `undefined` where its activation has
 * no [[Construct]] (a method, an accessor, a generator, an async function, a class field initializer or static block).
 * An arrow reads its function's binding, which it captures (`analyseClosureCaptures`); a constructor's read without
 * one is a build invariant.
 */
export function environmentRead(
  expr: ts.Expression,
  cx: Parameters<typeof lowerThis>[1] & { readonly resolver?: LaneResolver },
): IrValueId | undefined {
  if (expr.kind === ts.SyntaxKind.ThisKeyword) return lowerThis(expr, cx);
  if (!isNewTargetMeta(expr) || !onPreparedDynamicLane(cx.resolver)) return undefined;
  const bound = cx.scope.get(NEW_TARGET);
  if (bound?.kind === "local") return bound.value;
  const owner = newTargetOwner(expr);
  if (owner !== undefined && !isFunctionConstructor(owner) && !ts.isConstructorDeclaration(owner))
    return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
  throw new IrInvariantError(
    "selection-preparation-mismatch",
    "build",
    `ir/from-ast: new.target read without its constructor's binding (${cx.funcName})`,
  );
}

/**
 * The activation whose [[NewTarget]] a `new.target` reads: the nearest function, field or static block, not an arrow.
 */
function newTargetOwner(expr: ts.Expression): ts.Node | undefined {
  return ts.findAncestor(
    expr.parent,
    (node) => (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) || isInitializerElement(node),
  );
}

/** The `this` that `scope` binds: a local, or (#8167) a derived constructor's, read through its record. */
export function boundThis({
  scope,
  builder,
}: {
  scope: FrameScope;
  builder: IrFunctionBuilder;
}): IrValueId | undefined {
  const record = derivedThisRecord(scope);
  if (record !== undefined) return derivedThisRead(builder, record);
  const bound = scope.get("this");
  return bound?.kind === "local" ? bound.value : undefined;
}

/** The value of the `this` expression `expr`: the one its scope binds ({@link boundThis}) or the script's global object. */
function lowerThis(
  expr: ts.Expression,
  cx: {
    readonly scope: ReadonlyMap<string, ScopeBinding>;
    readonly builder: IrFunctionBuilder;
    readonly resolver?: Pick<IrFromAstResolver, "topLevelThis">;
    readonly funcName: string;
  },
): IrValueId {
  const value = boundThis(cx);
  if (value !== undefined) return value;
  const bound = cx.scope.get("this");
  if (bound === undefined) {
    const goal = cx.resolver?.topLevelThis?.(expr);
    if (goal === "script") return cx.builder.emitDynGlobalObject();
    if (goal === "module") return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
    demoteToLegacy(
      "body-shape-rejected",
      goal === "undetermined"
        ? `ir/from-ast: source goal is unknown for top-level 'this' (${cx.funcName})`
        : `ir/from-ast: 'this' reference outside an instance method body (${cx.funcName})`,
    );
  }
  demoteToLegacy("body-shape-rejected", `ir/from-ast: unexpected 'this' binding kind ${bound.kind} in ${cx.funcName}`);
}
