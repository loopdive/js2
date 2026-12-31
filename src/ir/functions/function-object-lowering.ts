// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// Canonical prepared function values and ordered property calls. The AST driver
// supplies its current recursive/coercion operations; this module never imports it.
import { propertyRead } from "../analysis/property-patterns.js";
import { constructGeneral } from "../classes/general-constructions.js";
import { spelledKey } from "../classes/general-uses.js";
import { throwIfNullish } from "../classes/present-values.js";
import {
  allocateSealedInstance,
  constructedBy,
  type SealedConstructionSite,
  type SealedSites,
} from "../classes/sealed-instances.js";
import {
  isNativeNumberDecimalFormatMethod,
  NATIVE_REALM_CATALOG,
} from "../../runtime/contracts/native-realm-catalog.js";
import { holdsPrivateState } from "../analysis/object-flow/instance-state.js";
import { asksOnlyTruth } from "../analysis/condition-position.js";
import { borrowedMethodCandidate } from "../analysis/borrowed-methods.js";
import { prototypeMethodCandidate } from "../analysis/prototype-method-targets.js";
import { planRegExpLineTerminatorRange } from "../analysis/regexp-line-terminator-range.js";
import { lowerRegExpLineTerminatorRange } from "../regexp/regexp-range-test-lowering.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { isRegExpMethod, lowerRegExpMethodCall, probeRegExpMethod } from "../regexp/regexp-method-call-lowering.js";
import { lowerRegExpLiteralReplaceNoMatch } from "../regexp/regexp-literal-replace-lowering.js";
import { lowerRegExpFactory } from "../regexp/regexp-factory.js";
import type { RegExpBuildAnswers } from "../regexp/regexp-literal-admission.js";
import { asciiPrefixMethodIdentity } from "../analysis/ascii-prefix-loop.js";
import { isUnshadowedUndefined } from "../../shared/ambient-intrinsics.js";
import { ts } from "../../ts-api.js";
import { recordFunctionText } from "../lowering/output-literal.js";
import { countedArguments, hasSpreadArgument } from "./counted-arguments.js";
import { isAsyncFunction, isAsyncGeneratorFunction, isGeneratorFunction } from "../async/generator-selection.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrImportedCallLoweringPlan, IrTopLevelFunctionValueLoweringPlan } from "../ast-lowering-plans.js";
import type { IrFunctionMemberClosures } from "./function-member-closure-plan.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { accumulateArray } from "../arrays/array-accumulation.js";
import { IR_CLOSURE_APPLY_ARGUMENTS, irClosureMethodReference } from "../core/closure-invocation-callables.js";
import { functionInstanceName, propertyKeyFunctionName } from "../../shared/named-evaluation.js";
import { expectedArgumentCountOfParams } from "../../shared/function-expected-argument-count.js";
import {
  FUNCTION_CONSTRUCTOR_KIND,
  type FunctionConstructorKind,
} from "../../shared/contracts/function-constructor-kind.js";
import {
  IR_DYN_ASYNC_FUNCTION,
  IR_DYN_ASYNC_GENERATOR_FUNCTION,
} from "../../shared/contracts/async-function-helper.js";
import { findConstructorImplementation } from "../../shared/class-syntax.js";
import {
  IR_DYN_CALL_ARGUMENT_FN,
  IR_DYN_CALL_BOX_FN,
  IR_DYN_CALL_VALUE_FN,
  NOT_A_FUNCTION,
} from "../../shared/contracts/dynamic-call-helpers.js";
import { isFunctionConstructor } from "../../shared/new-target-reads.js";
import type { IrUnitId } from "../identity.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { irTypeIsBoolean } from "../core/types.js";
import { asVal, irDynamic, irVal, type IrClosureSignature, type IrType, type IrValueId } from "../nodes.js";
import { demoteToLegacy, IrUnsupportedError } from "../outcomes.js";
import { describeIrType } from "../describe-ir-type.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import {
  type IdentifierRead,
  readsGlobalFunction,
  readsInheritedGlobal,
  namesGlobalProperty,
  realmIntrinsicRead,
} from "../bindings/identifier-read.js";
import { checkerOracleOf, isStatementDynamicModuleCall } from "../modules/module-bindings.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import { guardedMemberRead, type GuardedKeyContext } from "../dynamic/guarded-keys.js";
import { CONSTRUCT_SPREAD_HELPER, realmIntrinsicHelper } from "../program/dynamic-realm-calls.js";
import { realmHoldsStatic } from "../program/builtin-prototype-keys.js";
import {
  createsFunctionObjects,
  isFunctionObjectValue,
  onPreparedDynamicLane,
  type LaneResolver,
} from "./prepared-lane.js";
import { functionSourceTextOf } from "./function-source-text.js";
import { privateEntry } from "./private-entries.js";
import { lowerRealmIntrinsicRead, throwRealmError } from "../realm/realm-intrinsics.js";
import { spreadArgumentList } from "./spread-arguments.js";

export { createsFunctionObjects, isFunctionObjectValue, onPreparedDynamicLane, type LaneResolver };

/** Source-owned plan values shared by top-level and lifted lowering contexts. */
export interface FunctionValueLoweringPlans {
  readonly importedCalls?: ReadonlyMap<ts.CallExpression, IrImportedCallLoweringPlan>;
  readonly topLevelFunctionValues?: ReadonlyMap<ts.Identifier, IrTopLevelFunctionValueLoweringPlan>;
  readonly functionMemberClosures?: IrFunctionMemberClosures;
}

/** Keep all own keys, read order, and plan identities when forwarding a context. */
export function projectFunctionValueLoweringPlans(source: FunctionValueLoweringPlans | undefined): {
  readonly importedCalls: FunctionValueLoweringPlans["importedCalls"];
  readonly topLevelFunctionValues: FunctionValueLoweringPlans["topLevelFunctionValues"];
  readonly functionMemberClosures: FunctionValueLoweringPlans["functionMemberClosures"];
} {
  return {
    importedCalls: source?.importedCalls,
    topLevelFunctionValues: source?.topLevelFunctionValues,
    functionMemberClosures: source?.functionMemberClosures,
  };
}

export interface FunctionObjectLoweringHost extends GuardedKeyContext {
  readonly resolver?: GuardedKeyContext["resolver"] & RegExpBuildAnswers;
  readonly funcName: string;
  readonly ownerUnitId: IrUnitId;
  readonly dynamicCarrierIsExternref: () => boolean;
  /**
   * (#7354 F2) The resolver's answer, read through {@link createsFunctionObjects} like the resolver's own: where
   * closures are function objects, a call through a value is the native dispatcher `js.closure.call:N`.
   */
  readonly createsFunctionObjects: () => boolean;
  /** (#8378) The provenance: whether the value of `operand` may be a BigInt. */
  readonly mayBeBigInt: (operand: ts.Expression) => boolean;
  /** (#7354 O1) The identifier reads the unchanged global built-in of its name (`builtin-global-binding.ts`). */
  readonly isPristineGlobal: (identifier: ts.Identifier) => boolean;
  /** (#7350) The member rule (`foldsBuiltinMember`): a fold of `X.k`, the identifier being `X`, reads the built-in. */
  readonly foldsBuiltinMember: (identifier: ts.Identifier) => boolean;
  readonly requireOwner: (ownerUnitId: IrUnitId) => void;
  /** `expected` is a hint, by default the dynamic value. */
  readonly lowerExpression: (source: ts.Expression, expected?: IrType) => IrValueId;
  /**
   * (#9231) The one RegExp object that stands for a literal without `g` and `y`, whose `lastIndex` no search moves, in
   * questions that js2 asks by itself.
   */
  readonly sharedRegExp: (source: ts.Expression) => IrValueId | undefined;
  /** (#9204) `source` is a string literal or a local variable of its own, which nobody sees being read. */
  readonly runsNoCode: (source: ts.Expression) => boolean;
  readonly boxConcrete: (value: IrValueId, type: IrType, source: ts.Expression) => IrValueId | null;
  /** `String(v)`'s conversion of the evaluated `source`. */
  readonly toStringOf: (value: IrValueId, source: ts.Expression) => IrValueId;
  /** (#8948) Where instances of sealed constructors are made and reached, if the program has any. */
  readonly sealedSites: SealedSites | undefined;
  /** (#9568) Whether nothing reaches the object that `expr` makes any more when the function around it ends. */
  readonly makesTemporary: (expr: ts.NewExpression) => boolean;
}

/**
 * (#3214 B1) Read/create the canonical cached wrapper for one exact bare
 * top-level function-value site.  The codegen planning phase has already
 * materialized the matching symbolic trampoline/global declarations through
 * `ensureFuncClosureSingleton`; IR owns only the lazy access sequence.
 */
export function lowerTopLevelFunctionValue(
  plan: IrTopLevelFunctionValueLoweringPlan,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  cx.requireOwner(plan.ownerUnitId);
  if (plan.target.binding.kind !== "unit") {
    // invariant (producer-promise): identity resolution promised an exact unit — #4502.
    throw new Error(`ir/from-ast: top-level function value target ${plan.target.name} is not an exact unit`);
  }
  if (plan.trampoline.binding.kind !== "support") {
    // invariant (producer-promise): the prepared trampoline plan promised a compiler-support binding — #4502.
    throw new Error(`ir/from-ast: function-value trampoline ${plan.trampoline.name} is not compiler support`);
  }
  if (plan.accessor) {
    if (plan.accessor.binding.kind !== "support") {
      throw new Error(`ir/from-ast: function-value accessor ${plan.accessor.name} is not compiler support`);
    }
    const value = cx.builder.emitCall(plan.accessor, [], { kind: "callable", signature: plan.signature });
    if (value === null) throw new Error(`ir/from-ast: function-value accessor returned void (${cx.funcName})`);
    if (!plan.objectReceiver) return value;
    const dynamic = cx.builder.emitCall(irRuntimeFuncRef(IR_DYN_CALL_BOX_FN), [value], irDynamic());
    if (dynamic === null) throw new Error("function-object projection returned void");
    return dynamic;
  }
  const cache = plan.cacheGlobal;
  const cached = cx.builder.emitGlobalGet(cache, irVal({ kind: "externref" }));
  const isNull = cx.builder.emitRefIsNull(cached);
  const thenBody = cx.builder.collectBodyInstrs(() => {
    const closure = cx.builder.emitClosureNew(plan.trampoline, plan.signature, [], []);
    const external = cx.builder.emitCoerceToExternref(closure);
    cx.builder.emitGlobalSet(cache, external);
  });
  cx.builder.emitIfStmt({ cond: isNull, then: thenBody, else: [] });
  // `callable<S>` is the source boundary type and lowers to the exact same
  // externref global carrier. Retagging the final read avoids an unsound
  // externref→closure cast while preserving singleton identity.
  return cx.builder.emitGlobalGet(cache, { kind: "callable", signature: plan.signature });
}

/** (#7489) The program's strictness of `fn`'s code; without an answer the function refuses by name. */
function functionCodeStrict(
  fn: ts.FunctionLikeDeclaration,
  resolver: Pick<IrFromAstResolver, "closureCodeStrictness"> | undefined,
): boolean {
  const strict = resolver?.closureCodeStrictness?.(fn).functionCodeStrict;
  if (strict === undefined)
    throw new IrUnsupportedError(
      "type-resolution-unsupported",
      "build",
      "a function object's own caller needs its code's strictness",
    );
  return strict;
}

/**
 * A source function a function object is made of: a function, a method ((#9088) also `static constructor() {}`, a
 * constructor declaration TypeScript parses with no name node) or an accessor, or (#7840) a class, whose constructor it
 * is (its `constructor` member's code, or none).
 */
export type FunctionObjectSource =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.AccessorDeclaration
  | ts.ConstructorDeclaration
  | ts.ClassLikeDeclaration;

/**
 * (#7354 O2) Whether a source function has [[Construct]], and which: a function declaration or expression
 * (MakeConstructor in §10.2.9's callers) or (#7840) a class (ClassDefinitionEvaluation, §15.7.14); an arrow, a method,
 * an accessor, a generator or an async function has none. `init-function` records the answer, which `new` asks
 * (`dynamicConstruct`). (#8038) A generator declaration's, (#8123) expression's or (#8124) method's kind says it
 * is one: it gets its own `prototype`; (#8386) an async one's then moves to the async family
 * (`IR_DYN_ASYNC_GENERATOR_FUNCTION`).
 */
function constructorKindOf(fn: FunctionObjectSource): FunctionConstructorKind {
  if (ts.isClassLike(fn)) return FUNCTION_CONSTRUCTOR_KIND.class;
  if (isGeneratorFunction(fn)) return FUNCTION_CONSTRUCTOR_KIND.generator;
  return isFunctionConstructor(fn) ? FUNCTION_CONSTRUCTOR_KIND.function : FUNCTION_CONSTRUCTOR_KIND.none;
}

/** The parameters OrdinaryFunctionCreate counts: (#7840) a class's are its constructor's. */
function functionParameters(fn: FunctionObjectSource): readonly ts.ParameterDeclaration[] {
  return ts.isClassLike(fn) ? (findConstructorImplementation(fn)?.parameters ?? []) : fn.parameters;
}

/**
 * SetFunctionName's name of a source function, without an accessor's prefix ({@link accessorNamePrefix}); a computed
 * key the compiler cannot evaluate refuses by name.
 */
function ownFunctionName(fn: FunctionObjectSource): string {
  const key =
    ts.isMethodDeclaration(fn) || ts.isAccessor(fn)
      ? propertyKeyFunctionName(fn.name)
      : ts.isConstructorDeclaration(fn)
        ? "constructor"
        : functionInstanceName(fn);
  if (key === undefined)
    throw new IrUnsupportedError(
      "type-resolution-unsupported",
      "build",
      "the name of a function under a computed key needs the key's value",
    );
  return key;
}

/** SetFunctionName's prefix (§10.2.9 step 5): an accessor's `get ` or `set `. */
const accessorNamePrefix = (fn: FunctionObjectSource): string =>
  ts.isGetAccessor(fn) ? "get " : ts.isSetAccessor(fn) ? "set " : "";

/**
 * The name a function object is created with, before an accessor's prefix: a constant, or (#8159) a native string
 * computed at run time.
 */
export type FunctionObjectName = string | IrValueId;

function emitFunctionName(builder: IrFunctionBuilder, fn: FunctionObjectSource, name: FunctionObjectName): IrValueId {
  const prefix = accessorNamePrefix(fn);
  if (typeof name === "string") return builder.emitStringConst(prefix + name);
  return prefix ? builder.emitStringConcat(builder.emitStringConst(prefix), name) : name;
}

/** What a fresh function object is given; `source` is its text or an ASCII method's identity, null where nothing reads it. */
interface FunctionObjectParts {
  readonly name: () => IrValueId;
  readonly length: number;
  readonly constructorKind: FunctionConstructorKind;
  readonly ownsCaller?: boolean;
  readonly isAsciiMethod?: true;
  readonly source?: string | null;
}

/** Makes the fresh `closure` the function object the realm knows, and answers it as an external reference. */
export function initializeFunctionObject(
  builder: IrFunctionBuilder,
  closure: IrValueId,
  { name, length, constructorKind, ownsCaller = false, isAsciiMethod, source }: FunctionObjectParts,
): IrValueId {
  const type = builder.typeOf(closure);
  // invariant (producer-promise): callers pass the value `closure.new` just produced — #4502.
  if (type.kind !== "closure") throw new Error("ir/function-object-lowering: function object init needs its closure");
  const object = builder.emitCoerceToExternref(builder.emitCallablePack(closure, type.signature));
  const initializer = isAsciiMethod
    ? "init-ascii-method"
    : source === undefined
      ? "init-function"
      : "init-source-function";
  const absent = irVal({ kind: "externref" });
  const texts =
    source === undefined
      ? []
      : [
          source === null
            ? builder.emitConst({ kind: "null", ty: absent }, absent)
            : builder.emitCoerceToExternref(builder.emitStringConst(source)),
        ];
  builder.emitCall(
    irIntrinsicFuncRef(`js.object.${initializer}`),
    [
      object,
      builder.emitCoerceToExternref(name()),
      builder.emitConst({ kind: "f64", value: length }, irVal({ kind: "f64" })),
      builder.emitConst({ kind: "i32", value: constructorKind }, irVal({ kind: "i32" })),
      builder.emitConst({ kind: "bool", value: ownsCaller }, irVal({ kind: "i32", boolean: true })),
      ...texts,
    ],
    null,
  );
  return object;
}

/**
 * (#7354 F1b) A Prepared source function is a function object from its creation on: `js.object.init-function` gives
 * the fresh `closure`'s bag its `length` (OrdinaryFunctionCreate, the §15.1.5 count the legacy metadata uses), `name`
 * (SetFunctionName, codegen's §10.2.9 answer) and, for a constructor ({@link constructorKindOf}),
 * MakeConstructor's `prototype`, which (#7840) a class's constructor holds non-writable. Every site that creates a
 * function value calls this once, right after `closure.new` (a closure literal, a declaration's value), so the bag
 * is filled once however often the closure later becomes a dynamic value, and no function value reaches the kernel
 * without one. (#7354 O2) An object literal's accessor is
 * one too (`Object.getOwnPropertyDescriptor` reads it): named `get k` / `set k`, not a constructor
 * ({@link isFunctionObject} says which closures). A function whose name is a computed key the compiler cannot evaluate refuses by name.
 *
 * (#7489) A sloppy constructor function (a declaration or expression, neither a generator nor async: the functions
 * §17.1 lets an implementation extend) owns V8's `caller`, read only and (#9217) `undefined`; every other function's `caller` is
 * Function.prototype's %ThrowTypeError% accessor. The strictness is the program's (`closureCodeStrictness`); where
 * it has no answer for such a function the function refuses by name, since a guess would answer a sloppy function's
 * `caller` with the accessor's TypeError.
 *
 * (#7487) `name`, when given, is the name SetFunctionName gives instead of the function's own: a dynamic function's
 * is `"anonymous"`; (#8159) a class element's under a computed key is the native string its key's value names, to
 * which an accessor's prefix is added.
 */
export function emitFunctionObjectInit(
  builder: IrFunctionBuilder,
  closure: IrValueId,
  fn: FunctionObjectSource,
  resolver: Pick<IrFromAstResolver, "closureCodeStrictness" | "becomesText"> | undefined,
  name: FunctionObjectName = ownFunctionName(fn),
): void {
  const identity = asciiPrefixMethodIdentity(fn);
  const source = identity ? undefined : functionSourceTextOf(fn, name);
  const metadata = identity ?? source;
  const object = initializeFunctionObject(builder, closure, {
    name: () => emitFunctionName(builder, fn, name),
    length: expectedArgumentCountOfParams(functionParameters(fn)),
    constructorKind: constructorKindOf(fn),
    ownsCaller: isFunctionConstructor(fn) && !functionCodeStrict(fn, resolver),
    ...(identity && { isAsciiMethod: true }),
    // (#9902) A text that nothing can read is null. Another initializer without one would cost a further test at every
    // read of a function's properties (`pending-function-objects.ts`).
    source: recordFunctionText(fn, metadata && !identity && resolver?.becomesText?.(fn) === false ? null : metadata),
  });
  const kind = isAsyncGeneratorFunction(fn)
    ? IR_DYN_ASYNC_GENERATOR_FUNCTION
    : isAsyncFunction(fn)
      ? IR_DYN_ASYNC_FUNCTION
      : undefined;
  if (kind) builder.emitCall(irRuntimeFuncRef(kind), [object], null);
}

/**
 * (#7354 C2, #8383) Whether a call of a local closure binding is the dispatcher's, not the closure's direct call: where
 * a closure may read a receiver, which only the dispatcher installs, and on the Prepared lane with more arguments than
 * the signature has parameters, which only the dispatcher hands on as extras (a rest parameter's, `arguments`'), or
 * (#8532) a count only run time knows.
 */
export function callsThroughDispatcher(
  call: ts.CallExpression,
  signature: IrClosureSignature,
  resolver: (NonNullable<LaneResolver> & { closuresBindReceivers?(): boolean }) | undefined,
): boolean {
  const count = countedArguments(call.arguments)?.length ?? Infinity;
  return (
    resolver?.closuresBindReceivers?.() === true || (count > signature.params.length && onPreparedDynamicLane(resolver))
  );
}

/**
 * (#8266) A string, number or Boolean receiver's type, by the oracle's static type. Its member is GetV's (§7.3.3):
 * ToObject's wrapper owns no key but a string's indices and `length`, so the read reaches the realm's mutable wrapper
 * prototype.
 */
export function primitiveReceiverType(
  receiver: ts.Expression,
  checker: ts.TypeChecker,
): "string" | "number" | "boolean" | undefined {
  const tag = checkerOracleOf(checker).staticJsTypeOf(receiver);
  return tag === "string" || tag === "number" || tag === "boolean" ? tag : undefined;
}

/** Reads a primitive receiver's method ({@link primitiveReceiverType}) through its mutable realm prototype. */
export function primitiveRealmMethodCall(
  access: ts.PropertyAccessExpression,
  checker: ts.TypeChecker | undefined,
  receiverType?: IrType,
): boolean {
  const method = access.name.text;
  if (isNativeNumberDecimalFormatMethod(method)) {
    if (receiverType) return asVal(receiverType)?.kind === "f64";
    return checker !== undefined && primitiveReceiverType(access.expression, checker) === "number";
  }
  if (!checker) return false;
  // The new primitive-receiver route can run only the realm's default Unicode mapping.
  // Stored methods and dynamic receivers already use identity dispatch, whose runtime guard
  // distinguishes the omitted locale from an explicit locale that needs Intl.
  if ((method === "toLocaleLowerCase" || method === "toLocaleUpperCase") && ts.isCallExpression(access.parent)) {
    const locale = access.parent.arguments[0];
    if (locale && access.parent.expression === access) {
      const first = skipOuterExpressions(locale);
      if (!ts.isVoidExpression(first) && !isUnshadowedUndefined(first)) return false;
    }
  }
  return primitiveReceiverType(access.expression, checker) !== undefined;
}

/**
 * (#7352) Whether the realm holds the static `path` (`"Array.isArray"`) as a function value: only where closures are
 * function objects, the lane whose program has a realm (`staticPredicatePlan`'s `realmHolds`).
 */
export const realmStatics =
  (resolver: { createsFunctionObjects?(): boolean } | undefined) =>
  (path: string): boolean =>
    createsFunctionObjects(resolver) && realmHoldsStatic(path);

/**
 * (#7354 O2) Whether the closure literal `fn` is created as a function object: where closures are, every one except an
 * accessor that keeps the checker's typed signature (`sourceDynamicClosureSignature`: in an exported, typed #3518
 * function), as before O2, and (#8329) a class member's, whose function object is its trampoline's (`class-values.ts`).
 */
export function isFunctionObject<Fn extends ts.FunctionLikeDeclaration>(
  resolver:
    | { createsFunctionObjects?(): boolean; dynamicClosureSignature?(fn: ts.FunctionLikeDeclaration): unknown }
    | undefined,
  fn: Fn,
): fn is Fn & FunctionObjectSource {
  return (
    createsFunctionObjects(resolver) &&
    !ts.isClassLike(fn.parent) &&
    (!ts.isAccessor(fn) || resolver?.dynamicClosureSignature?.(fn) !== undefined)
  );
}

export function functionObjectDynamicValue(
  value: IrValueId,
  source: ts.Expression,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  let type = cx.builder.typeOf(value);
  if (type.kind === "dynamic") return value;
  if (type.kind === "closure") {
    value = cx.builder.emitCallablePack(value, type.signature);
    type = cx.builder.typeOf(value);
  }
  const primitive = cx.boxConcrete(value, type, source);
  if (primitive !== null) return primitive;
  if (
    type.kind === "callable" ||
    type.kind === "object" ||
    type.kind === "class" ||
    type.kind === "extern" ||
    asVal(type)?.kind === "externref" ||
    asVal(type)?.kind === "ref" ||
    asVal(type)?.kind === "ref_null"
  ) {
    const external = type.kind === "callable" ? value : cx.builder.emitCoerceToExternref(value);
    const dynamic = cx.builder.emitCall(irRuntimeFuncRef(IR_DYN_CALL_BOX_FN), [external], irDynamic());
    if (dynamic === null) throw new Error("function-object value projection returned void");
    return dynamic;
  }
  demoteToLegacy(
    "operand-coercion-unsupported",
    `ir/from-ast: function member operand has no canonical carrier (${cx.funcName})`,
  );
}

/** (#9173) The callee of a call that reaches only functions of `signature`, each of which was made with it. */
export function knownCallee(value: IrValueId, signature: IrClosureSignature, builder: IrFunctionBuilder): IrValueId {
  const { kind } = builder.typeOf(value);
  return kind === "closure" || kind === "callable" ? value : builder.emitCallableOf(value, signature);
}

/** (#9360) The callee of a direct call: the `__self` that the code of a closure of `signature` takes. */
export function closureOf(value: IrValueId, signature: IrClosureSignature, builder: IrFunctionBuilder): IrValueId {
  const { kind } = builder.typeOf(value);
  if (kind === "closure") return value;
  const view = kind === "callable" ? value : builder.emitCoerceToExternref(value);
  return builder.emitFrameHeld(view, { kind: "closure", signature });
}

/**
 * The operand of a built-in call from-ast intercepts, on the dynamic carrier. The Prepared path converts any other one as
 * a call's argument; the ordinary pipeline withdraws the function, as legacy has the typed form.
 */
export function interceptedOperand(
  value: IrValueId,
  source: ts.Expression,
  method: string,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  const type = cx.builder.typeOf(value);
  if (type.kind === "dynamic" || createsFunctionObjects(cx)) return functionObjectDynamicValue(value, source, cx);
  demoteToLegacy(
    "method-call-unsupported",
    `ir/from-ast: ${method} of ${describeIrType(type)} operand is deferred (${cx.funcName})`,
  );
}

/**
 * A concrete value for a dynamic parameter, return or argument crosses the same explicit carrier boundary as a
 * concrete equality operand (#2949 S5.P): the canonical tag-aware boxer, and (#7320) a closure boxes as a function
 * value (`functionObjectDynamicValue`). (#7354 O1c) Where closures are function objects, a raw externref (a #7128
 * open-carrier local) boxes as it is: the legalization proves its kind from its definition (`carrierKindOf`) and
 * refuses one it cannot. A value with no box (an ambiguous ref or i32) is returned as it is, so the caller's
 * assignability check refuses it.
 */
export function concreteIntoDynamic(
  value: IrValueId,
  source: ts.Expression,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  const type = cx.builder.typeOf(value);
  if (type.kind === "dynamic") return value;
  const boxed =
    type.kind === "closure"
      ? functionObjectDynamicValue(value, source, cx)
      : asVal(type)?.kind === "externref" && createsFunctionObjects(cx)
        ? cx.builder.emitBox(value, irDynamic())
        : cx.boxConcrete(value, type, source);
  return boxed ?? value;
}

/**
 * A value stored into a dynamic carrier: a concrete value boxed, and (#7354 F1b) where closures are function values
 * ({@link createsFunctionObjects}) a closure as its function value. A value with no carrier is returned as it is, for
 * the caller to refuse.
 */
export function storedCarrierValue(value: IrValueId, source: ts.Expression, cx: FunctionObjectLoweringHost): IrValueId {
  const type = cx.builder.typeOf(value);
  if (type.kind === "dynamic") return value;
  const boxed = createsFunctionObjects(cx)
    ? concreteIntoDynamic(value, source, cx)
    : cx.boxConcrete(value, type, source);
  return boxed ?? value;
}

/**
 * Whether `+` boxes operands that `binaryOperandsAdmissible` has no family for: (#9097) a function beside a dynamic
 * value, whose ToPrimitive is its text; (#9045) a Boolean that the checker does not know, which a sealed field or a
 * direct call's result can be.
 */
export function additionTakesCarrier(lt: IrType, rt: IrType, host: FunctionObjectLoweringHost): boolean {
  if (host.sealedSites && asVal(lt) && asVal(rt)) return irTypeIsBoolean(lt) || irTypeIsBoolean(rt);
  const kinds = [lt.kind, rt.kind];
  return onPreparedDynamicLane(host) && kinds.includes("dynamic") && kinds.includes("closure");
}

/** `value` on the carrier ({@link storedCarrierValue}), or `null` where it has none: the caller refuses by name. */
export function carrierOperand(
  value: IrValueId,
  source: ts.Expression,
  cx: FunctionObjectLoweringHost,
): IrValueId | null {
  const carried = storedCarrierValue(value, source, cx);
  return cx.builder.typeOf(carried).kind === "dynamic" ? carried : null;
}

/** An `&&` / `||` / `??` operand on the carrier ({@link storedCarrierValue}). A value with no carrier refuses by name. */
export function logicalOperandCarrier(
  value: IrValueId,
  operand: ts.Expression,
  side: "left" | "right",
  opName: string,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  return (
    carrierOperand(value, operand, cx) ??
    demoteToLegacy(
      "logical-value-unsupported",
      `ir/from-ast: operator '${opName}' ${side} operand of ${describeIrType(cx.builder.typeOf(value))} has no dynamic carrier in ${cx.funcName}`,
    )
  );
}

/**
 * A dynamic member store's key or value, or (#7354 C2) a dynamic construct's argument (`role`), onto the carrier
 * ({@link storedCarrierValue}). A value with no carrier refuses by name.
 */
export function dynamicStoreOperand(
  value: IrValueId,
  source: ts.Expression,
  cx: FunctionObjectLoweringHost,
  role:
    | "member-store"
    | "member receiver"
    | "construct argument"
    | "realm static argument"
    | "console argument"
    | "conversion operand"
    | "array element"
    | "iterable"
    | "host entry argument",
): IrValueId {
  const carried = carrierOperand(value, source, cx);
  if (carried !== null) return carried;
  throw new IrUnsupportedError(
    "operand-coercion-unsupported",
    "build",
    `ir/from-ast: dynamic ${role} operand of ${describeIrType(cx.builder.typeOf(value))} has no dynamic carrier (${cx.funcName})`,
  );
}

/** Evaluate the callee and arguments in order. A spread constructs over the collected array (#8337). */
export function lowerDynamicConstruct(expr: ts.NewExpression, cx: FunctionObjectLoweringHost): IrValueId {
  const sealed = cx.sealedSites?.construction(expr);
  if (sealed) return constructSealed(expr, sealed, cx);
  const lower = (argument: ts.Expression) =>
    dynamicStoreOperand(cx.lowerExpression(argument), argument, cx, "construct argument");
  const args = expr.arguments ?? [];
  const kept = (made: IrValueId): IrValueId => {
    if (cx.makesTemporary(expr)) cx.builder.emitObjectTemporary(made);
    return made;
  };
  const general = cx.sealedSites?.generalConstruction(expr);
  if (general)
    return kept(
      constructGeneral(cx.builder, general, args.map(lower), () =>
        namedMemberRead(cx.builder, constructCallee(expr, cx), "prototype"),
      ),
    );
  const callee = constructCallee(expr, cx);
  if (!hasSpreadArgument(expr)) {
    const values = args.map(lower);
    return kept(
      lowerRegExpFactory(expr, cx, callee, values) ??
        cx.builder.emitDynConstruct(callee, values, holdsPrivateState(expr)),
    );
  }
  if (!onPreparedDynamicLane(cx)) {
    throw new IrUnsupportedError(
      "constructor-arity-unsupported",
      "build",
      `ir/from-ast: dynamic construct spread argument escaped selection (${cx.funcName})`,
    );
  }
  const { array } = accumulateArray(cx.builder, args, lower);
  return cx.builder.emitCall(irRuntimeFuncRef(CONSTRUCT_SPREAD_HELPER), [callee, array], irDynamic())!;
}

function constructCallee(expr: ts.NewExpression, cx: FunctionObjectLoweringHost): IrValueId {
  const callee = concreteIntoDynamic(cx.lowerExpression(expr.expression), expr.expression, cx);
  if (cx.builder.typeOf(callee).kind === "dynamic") return callee;
  throw new IrUnsupportedError(
    "constructor-resolution-unsupported",
    "build",
    `ir/from-ast: dynamic construct callee "${expr.expression.getText()}" lost its carrier (${cx.funcName})`,
  );
}

/** (#8948) `new F(…)` of a sealed constructor. (#9117) A direct call runs F's code where it can. */
function constructSealed(
  expr: ts.NewExpression,
  site: SealedConstructionSite,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  const { builder } = cx;
  const args = expr.arguments ?? [];
  const early = site.isSteady ? undefined : constructCallee(expr, cx);
  // §10.2.2 step 5: the prototype is read, and the object made, after the arguments.
  const make = () =>
    allocateSealedInstance(builder, site, () =>
      namedMemberRead(builder, early ?? constructCallee(expr, cx), "prototype"),
    );
  if (site.run) {
    const given = args.map((argument) => functionObjectDynamicValue(cx.lowerExpression(argument), argument, cx));
    const instance = make();
    return constructedBy(builder, site, instance, site.run(builder, instance, given));
  }
  let instance!: IrValueId;
  const result = nativeClosureCall(early!, () => (instance = make()), args, cx);
  return constructedBy(builder, site, instance, result);
}

/** (#9045) A call whose function the facts know, or undefined where they do not. */
export function lowerSealedCall(expr: ts.CallExpression, cx: FunctionObjectLoweringHost): IrValueId | undefined {
  const direct = cx.sealedSites?.call(expr, cx.builder, {
    value: (source) => functionObjectDynamicValue(cx.lowerExpression(source), source, cx),
    numbers: cx.lowerExpression,
    readMethod: (key, receiver) => void namedMemberRead(cx.builder, receiver, key),
    callFunction: (callee, args) => callWithoutThis(cx.builder, callee, args),
    throwNotCallable: () => throwRealmError("%TypeError%", "Value is not callable", cx.builder),
  });
  return direct ?? lowerCallWithSelf(expr, cx);
}

/** (#9698) `f.call(self, …)` of a function of the program: the call that `Function.prototype.call` makes. */
function lowerCallWithSelf(
  { expression: callee, arguments: [self, ...others] }: ts.CallExpression,
  cx: FunctionObjectLoweringHost,
): IrValueId | undefined {
  const { builder, sealedSites } = cx;
  if (!self || ts.isSpreadElement(self) || ts.isOptionalChain(callee) || propertyRead(callee, "none")?.key !== "call")
    return undefined;
  const { expression } = callee as ts.PropertyAccessExpression;
  if (!sealedSites?.callees.isOwn(expression) || !sealedSites.callees.isOnly(callee, "Function.prototype.call"))
    return undefined;
  const value = (source: ts.Expression) =>
    builder.made(functionObjectDynamicValue(cx.lowerExpression(source), source, cx));
  const read = value(expression);
  const fn = builder.made(throwIfNullish(builder, read, () => void namedMemberRead(builder, read, "call")));
  return nativeClosureCall(fn, value(self), others, cx);
}

/**
 * (#7106, #7354 C2) The generic `value instanceof target` over two dynamic values: the left operand, then the right,
 * each a dynamic value (a concrete one boxed), then `dyn.instanceof`.
 */
export function lowerDynamicInstanceOf(expr: ts.BinaryExpression, cx: FunctionObjectLoweringHost): IrValueId {
  const value = concreteIntoDynamic(cx.lowerExpression(expr.left), expr.left, cx);
  const target = concreteIntoDynamic(cx.lowerExpression(expr.right), expr.right, cx);
  if (cx.builder.typeOf(value).kind !== "dynamic" || cx.builder.typeOf(target).kind !== "dynamic") {
    demoteToLegacy(
      "operand-coercion-unsupported",
      `ir/from-ast: dynamic instanceof operand lost its dynamic carrier (${cx.funcName})`,
    );
  }
  if (!cx.sealedSites) return cx.builder.emitDynInstanceOf(value, target);
  return cx.sealedSites.instanceTest(expr, cx.builder, value, target, () =>
    namedMemberRead(cx.builder, target, "prototype"),
  );
}

/** The key of `access` as a dynamic value: the name it spells, or its expression evaluated. */
export function dynamicMemberKey(
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  if (ts.isPropertyAccessExpression(access))
    return cx.builder.emitBox(cx.builder.emitStringConst(access.name.text), irDynamic(JS_TAG_IDS.String));
  const { argumentExpression } = access;
  return functionObjectDynamicValue(cx.lowerExpression(argumentExpression), argumentExpression, cx);
}

/** The [[Get]] of `access` on `receiver`, a dynamic value already evaluated; an element access's key runs after it. */
export function dynamicMemberRead(
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  receiver: IrValueId,
  cx: FunctionObjectLoweringHost,
  evaluatedKey?: IrValueId,
): IrValueId {
  const sealed = cx.sealedSites?.member(access);
  if (ts.isPropertyAccessExpression(access))
    return sealed ? sealed.readDynamic(cx.builder, receiver) : namedMemberRead(cx.builder, receiver, access.name.text);
  const key = evaluatedKey ?? dynamicMemberKey(access, cx);
  return sealed
    ? sealed.readDynamic(cx.builder, receiver, key)
    : guardedMemberRead(receiver, access.argumentExpression, key, cx);
}

export function memberCallCandidate(access: ts.PropertyAccessExpression | ts.ElementAccessExpression) {
  return prototypeMethodCandidate(access) ?? borrowedMethodCandidate(access);
}

export function lowerFunctionObjectMemberCall(
  expr: ts.CallExpression,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  return lowerDynamicMemberCall(expr, access, () => cx.lowerExpression(access.expression), cx);
}

/**
 * `recv.m(…)` / `recv[k](…)`: the receiver evaluated once, the member's [[Get]], then the call through its value with
 * the receiver as `this` (§13.3.6.1 EvaluateCall: the callee is got before the arguments are evaluated). (#7354 F2) On
 * the Prepared lane every dynamic receiver's method call takes this path; a receiver that is not yet the dynamic value
 * (an element-access call's) is put into it first.
 */
export function lowerDynamicMemberCall(
  expr: ts.CallExpression,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  lowerReceiver: () => IrValueId,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  refuseCallShape(
    expr,
    access.questionDotToken !== undefined,
    "method-call-unsupported",
    "optional/spread function-object member call is unsupported",
    cx,
  );
  if (!createsFunctionObjects(cx)) {
    const receiver = cx.builder.made(lowerReceiver());
    const callee = dynamicMemberRead(access, receiver, cx);
    return applyDynamicCallee(callee, receiver, expr.arguments, notCallable("Value is not callable"), cx);
  }
  const evaluateReceiver = () => cx.builder.made(functionObjectDynamicValue(lowerReceiver(), access.expression, cx));
  const range = planRegExpLineTerminatorRange(expr);
  if (
    range === undefined &&
    ts.isPropertyAccessExpression(access) &&
    isRegExpMethod(access.name.text) &&
    expr.arguments.length === 1 &&
    !hasSpreadArgument(expr) &&
    hasRegExpLiteral(expr.getSourceFile())
  ) {
    const [argument] = expr.arguments;
    return lowerRegExpMethodCall(cx.builder, access.name.text, {
      isPlain: access.name.text === "test" && cx.sealedSites?.callees.isPlainTest(access) === true,
      shared: () => cx.sharedRegExp(access.expression),
      receiver: evaluateReceiver,
      callee: (receiver) => dynamicMemberRead(access, receiver, cx),
      argumentRunsNoCode: cx.runsNoCode(argument!),
      argument: () => functionObjectDynamicValue(cx.lowerExpression(argument!), argument!, cx),
      call: (callee, receiver, subject) =>
        callFunctionObject(
          cx.builder,
          callee,
          receiver,
          [cx.builder.emitCoerceToExternref(subject)],
          prototypeMethodCandidate(access),
        ),
    });
  }
  const receiver = evaluateReceiver();
  const read = () => dynamicMemberRead(access, receiver, cx);
  const ordinary = (method: IrValueId) =>
    nativeClosureCall(method, receiver, expr.arguments, cx, memberCallCandidate(access));
  // (#10199) A built-in method is told by the read of its name, which is another one for a struct.
  const isStruct = cx.sealedSites?.isStructInCall(expr, cx.builder, receiver);
  if (isStruct !== undefined)
    return cx.builder.emitIfElseValue(
      isStruct,
      () => ordinary(read()),
      () => ordinary(namedMemberRead(cx.builder, receiver, spelledKey(access)!)),
      irDynamic(),
    );
  const callee = range ? readRangeMethod(cx.builder, receiver, read) : read();
  if (ts.isPropertyAccessExpression(access) && access.name.text === "replace") {
    const fast = lowerRegExpLiteralReplaceNoMatch(cx.builder, expr.arguments, receiver, callee, () => ordinary(callee));
    if (fast !== undefined) return fast;
  }
  return range
    ? lowerRegExpLineTerminatorRange(cx.builder, range, receiver, callee, cx.lowerExpression(range.receiver), () =>
        ordinary(callee),
      )
    : ordinary(callee);
}

function readRangeMethod(b: IrFunctionBuilder, receiver: IrValueId, read: () => IrValueId): IrValueId {
  if (forcesMiss()) return read();
  const { own, isOther } = probeRegExpMethod(b, "test", b.emitCoerceToExternref(receiver));
  return b.emitIfElseValue(isOther, read, () => own, irDynamic());
}

/**
 * The Prepared lane's call through the value of a callee that is neither an identifier nor a property access: an
 * element access (`o[k](…)`, its receiver is `this`), or (#7354 T) a callee that is no Reference — outer parentheses
 * skipped, so `(o.m)()` keeps its receiver while `(0, o.m)()`, `(c ? o.m : g)()`, `(o.m = g)()`, `f()()` and an IIFE
 * do not (§13.3.6.1) — called with `this` undefined as {@link lowerBindingCall} does; a call of one of js2's
 * own functions (`private-entries.ts`). `undefined` elsewhere.
 */
export function lowerPreparedValueCallee(
  expr: ts.CallExpression,
  lane: Parameters<typeof realmIntrinsicRead>[1],
  host: () => FunctionObjectLoweringHost,
): IrValueId | undefined {
  if (!createsFunctionObjects(lane)) return undefined;
  const callee = skipOuterExpressions(expr.expression);
  if (ts.isElementAccessExpression(expr.expression))
    return lowerFunctionObjectMemberCall(expr, expr.expression, host());
  // (#7354 G1) A built-in the realm holds as a value (`TypeError(m)`) is called through it.
  if (ts.isIdentifier(callee) && realmIntrinsicRead(callee, lane) !== undefined)
    return lowerBindingCall(expr, undefined, host());
  const entry = ts.isIdentifier(callee)
    ? privateEntry(callee, (name) => lane?.unboundGlobalName?.(name) !== undefined)
    : undefined;
  if (entry) {
    const cx = host();
    refuseCallShape(
      expr,
      false,
      "call-resolution-unsupported",
      `optional call of ${expr.expression.getText()}`,
      cx,
      false,
    );
    return entry(expr, cx.builder, (argument) =>
      dynamicStoreOperand(cx.lowerExpression(argument), argument, cx, "host entry argument"),
    );
  }
  if (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
    return undefined;
  return lowerBindingCall(expr, undefined, host());
}

/** Whether the call must fetch a dynamic module binding before dispatch. */
export function readsDynamicModuleCallee(
  call: ts.CallExpression,
  name: ts.Identifier,
  binding: ScopeBinding | undefined,
  lane: boolean,
  cx: { readonly resolver?: IrFromAstResolver; readonly directCalls?: ReadonlyMap<ts.CallExpression, unknown> },
): boolean {
  const inHome = (callee: ts.Identifier) => cx.resolver?.resolveModuleBinding?.(callee)?.type.kind === "dynamic";
  return (
    (binding === undefined || (lane && binding.kind === "moduleGlobal")) &&
    !cx.directCalls?.has(call) &&
    (lane ? inHome(name) : isStatementDynamicModuleCall(call, inHome))
  );
}

/**
 * (#7354 C2, G1) On the Prepared lane, whether an identifier no scope binds reads the dynamic value: a dynamic module
 * home, a built-in function object the realm holds (`realmIntrinsicRead`), or (#7363, #8004) a property of the global
 * object asked for when the read runs (`identifier-read.ts`'s "global-object-property").
 */
export function readsDynamicGlobal(node: ts.Identifier, resolver: IrFromAstResolver | undefined): boolean {
  if (!createsFunctionObjects(resolver)) return false;
  return (
    resolver?.resolveModuleBinding?.(node)?.type.kind === "dynamic" ||
    readsGlobalFunction(node, resolver) ||
    realmIntrinsicRead(node, resolver) !== undefined ||
    namesGlobalProperty(node, resolver) ||
    readsInheritedGlobal(node, resolver)
  );
}

/**
 * Whether a callee is called through a value the global environment holds and no call plan knows: a mutable Script
 * property (it outranks a source callee plan for its initializer); a global direct eval's `var` (#7363), (#8004) a
 * name nothing binds that code may create there, or (#8403) the global `undefined` only where the program creates a
 * function value: without one no dispatcher calls it, and the call keeps its by-name refusal (from-ast `lowerCall`).
 */
export const callsGlobalValue = (read: IdentifierRead<unknown>, resolver: IrFromAstResolver | undefined): boolean =>
  read.kind === "script-property" ||
  ((read.kind === "global-object-property" || read.kind === "global-undefined") &&
    resolver?.createsFunctionValues?.() === true);

/** (#9345) The built-in `id` that `member` reads off the global object; (#8754) as a condition it is true, like every built-in. */
export function lowerGlobalMember(member: ts.Expression, id: string, builder: IrFunctionBuilder): IrValueId {
  return asksOnlyTruth(member)
    ? builder.emitConst({ kind: "bool", value: true }, irVal({ kind: "i32", boolean: true }))
    : lowerRealmIntrinsicRead(id, builder);
}

/** GetValue throws the intrinsic ReferenceError even when the source shadows its name. */
export function lowerUnresolvableRead(name: string, builder: IrFunctionBuilder): IrValueId {
  return throwRealmError("%ReferenceError%", name + " is not defined", builder);
}

/**
 * (#7106 Stage 4) `f(…)` through a binding that holds a dynamic value (`func()` in assert.js's `assert.throws`): a
 * dynamic local or parameter, or a script `var`'s dynamic home (`scriptVar`, its declaration). No Reference base, so
 * thisArgument is `undefined` (§13.3.6.2). The callee is evaluated first, then the arguments, then IsCallable.
 * (#7354 F2) On the Prepared lane that is the native dispatcher's call (`nativeClosureCall`); on the ordinary pipeline
 * it is legacy's bare dynamic call — its `called value is not a function` TypeError, whose text the declaration picks
 * ({@link scriptVarCalleeNotCallableMessages}), and `__apply_closure` installing the undefined receiver as
 * `__current_this` for the callee's duration, as legacy's bare-call receiver reset does.
 */
export function lowerBindingCall(
  expr: ts.CallExpression,
  scriptVar: ts.Declaration | undefined,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  // (#7354 C2) A local's closure is called as its function value.
  const callee = functionObjectDynamicValue(cx.lowerExpression(expr.expression), expr.expression, cx);
  if (cx.builder.typeOf(callee).kind !== "dynamic")
    demoteToLegacy("call-resolution-unsupported", `ir/from-ast: dynamic callee lost its carrier in ${cx.funcName}`);
  refuseCallShape(expr, false, "call-resolution-unsupported", "optional/spread dynamic value call is unsupported", cx);
  const receiver = cx.builder.emitDynUndefined();
  return createsFunctionObjects(cx)
    ? nativeClosureCall(callee, receiver, expr.arguments, cx, borrowedMethodCandidate(expr.expression))
    : applyDynamicCallee(callee, receiver, expr.arguments, scriptVarCalleeNotCallableMessages(scriptVar), cx);
}

/**
 * (#8135) A call through a `callee` already got from a Reference whose `this` is `receiver` (a `with` binding object's
 * WithBaseObject, or undefined), on the Prepared lane.
 */
export function lowerReceiverCall(
  expr: ts.CallExpression,
  callee: IrValueId,
  receiver: IrValueId,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  refuseCallShape(expr, false, "call-resolution-unsupported", "optional/spread dynamic value call is unsupported", cx);
  return nativeClosureCall(callee, receiver, expr.arguments, cx);
}

/** Only ordinary calls through Prepared values can collect a dynamic argument list. */
function refuseCallShape(
  expr: ts.CallExpression,
  optionalAccess: boolean,
  reason: "method-call-unsupported" | "call-resolution-unsupported",
  text: string,
  cx: FunctionObjectLoweringHost,
  allowSpread = createsFunctionObjects(cx),
): void {
  const spread = hasSpreadArgument(expr);
  if (!optionalAccess && !expr.questionDotToken && (!spread || allowSpread)) return;
  demoteToLegacy(
    reason,
    createsFunctionObjects(cx) && spread
      ? `ir/from-ast: call through a value with a spread argument (${cx.funcName})`
      : text,
  );
}

const regexpLiterals = new WeakMap<ts.SourceFile, boolean>();

function hasRegExpLiteral(source: ts.SourceFile): boolean {
  const prior = regexpLiterals.get(source);
  if (prior !== undefined) return prior;
  const pending: ts.Node[] = [source];
  const visit = (node: ts.Node) => {
    pending.push(node);
  };
  let found = false;
  while (pending.length && !found) {
    const node = pending.pop()!;
    found = ts.isRegularExpressionLiteral(node);
    if (!found) ts.forEachChild(node, visit);
  }
  regexpLiterals.set(source, found);
  return found;
}

/** The TypeError text for a callee that is null/undefined, and for any other non-callable value. */
interface NotCallableMessages {
  readonly nullish: string;
  readonly other: string;
}

function notCallable(message: string): NotCallableMessages {
  return { nullish: message, other: message };
}

/**
 * (#7287) Legacy's TypeError text when a script `var` callee is not callable.
 * A `var` initialized with a function expression or an arrow compiles to a
 * typed closure call, whose null check reads "Cannot access property on null
 * or undefined" when the slot holds null or undefined (before initialization,
 * after `p = null`). Any other non-callable value, and every other `var`,
 * takes the generic dynamic call's text (legacy traps on `p = 5`; this throws
 * the TypeError node throws).
 */
function scriptVarCalleeNotCallableMessages(declaration: ts.Declaration | undefined): NotCallableMessages {
  const initializer = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
  return initializer !== undefined && (ts.isFunctionExpression(initializer) || ts.isArrowFunction(initializer))
    ? { nullish: "Cannot access property on null or undefined", other: NOT_A_FUNCTION }
    : notCallable(NOT_A_FUNCTION);
}

function applyDynamicCallee(
  callee: IrValueId,
  receiver: IrValueId,
  argumentSources: readonly ts.Expression[],
  notCallableMessages: NotCallableMessages,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  const args = cx.builder.emitCall(irRuntimeFuncRef("__objvec_new"), [], irVal({ kind: "externref" }));
  if (args === null) throw new Error("native argument vector returned void");
  for (const argument of argumentSources) {
    const value = functionObjectDynamicValue(cx.lowerExpression(argument), argument, cx);
    const external = cx.builder.emitCall(
      irRuntimeFuncRef(IR_DYN_CALL_ARGUMENT_FN),
      [value],
      irVal({ kind: "externref" }),
    );
    if (external === null) throw new Error("native argument projection returned void");
    cx.builder.emitCall(irRuntimeFuncRef("__objvec_push"), [args, external], null);
  }
  const externalCallee = cx.builder.emitCall(
    irRuntimeFuncRef(IR_DYN_CALL_VALUE_FN),
    [callee],
    irVal({ kind: "externref" }),
  );
  const externalReceiver = cx.builder.emitCall(
    irRuntimeFuncRef(IR_DYN_CALL_VALUE_FN),
    [receiver],
    irVal({ kind: "externref" }),
  );
  if (externalCallee === null || externalReceiver === null) throw new Error("native call projection returned void");
  const callable = cx.builder.emitCall(irRuntimeFuncRef("__is_callable"), [externalCallee], irVal({ kind: "i32" }));
  if (callable === null) throw new Error("native callable classifier returned void");
  const throwNotCallable = (text: string) =>
    cx.builder.collectBodyInstrs(() => {
      const message = cx.builder.emitCoerceToExternref(cx.builder.emitStringConst(text));
      const error = cx.builder.emitCall(irRuntimeFuncRef("__new_TypeError"), [message], irVal({ kind: "externref" }));
      if (error === null) throw new Error("native TypeError constructor returned void");
      cx.builder.emitThrow(error);
    });
  const refusal =
    notCallableMessages.nullish === notCallableMessages.other
      ? throwNotCallable(notCallableMessages.other)
      : cx.builder.collectBodyInstrs(() => {
          cx.builder.emitIfStmt({
            cond: emitNullishTest(cx.builder, callee),
            then: throwNotCallable(notCallableMessages.nullish),
            else: throwNotCallable(notCallableMessages.other),
          });
        });
  cx.builder.emitIfStmt({
    cond: cx.builder.emitUnary("i32.eqz", callable, irVal({ kind: "i32" })),
    then: refusal,
    else: [],
  });
  const result = cx.builder.emitCall(
    irRuntimeFuncRef("__apply_closure"),
    [externalCallee, externalReceiver, args],
    irVal({ kind: "externref" }),
  );
  if (result === null) throw new Error("native closure application returned void");
  const dynamic = cx.builder.emitCall(irRuntimeFuncRef(IR_DYN_CALL_BOX_FN), [result], irDynamic());
  if (dynamic === null) throw new Error("function-object call result projection returned void");
  return dynamic;
}

/**
 * (#7354 F2) The Prepared lane's call through a value: the arguments in source order (after the callee, which the
 * caller evaluated), each as a dynamic value, and one `js.closure.call:N(receiver, callee, …args)`. The native
 * dispatcher installs `receiver` as `__current_this` for the call, pads missing arguments with `undefined` and drops
 * extra ones by the callee's arity, and throws its catchable TypeError for a value that is not a source closure. Its
 * result is a dynamic value whose kind only the callee knows. (#8948) A constructor's receiver is made after the
 * arguments, by the function `receiver` then is.
 */
export function nativeClosureCall(
  callee: IrValueId,
  receiver: IrValueId | (() => IrValueId),
  argumentSources: readonly ts.Expression[],
  cx: FunctionObjectLoweringHost,
  prototypeMethod?: string,
): IrValueId {
  const { builder } = cx;
  const receive = () => (typeof receiver === "function" ? receiver() : receiver);
  // (§13.3.8) GetValue of the callee precedes every argument. Exhaust a spread
  // before evaluating the next expression, even when the callee is not callable.
  if (hasSpreadArgument({ arguments: argumentSources })) {
    const list = spreadArgumentList(builder, argumentSources, (argument) =>
      functionObjectDynamicValue(cx.lowerExpression(argument), argument, cx),
    );
    return builder.emitCall(
      irIntrinsicFuncRef(IR_CLOSURE_APPLY_ARGUMENTS),
      [builder.emitCoerceToExternref(callee), builder.emitCoerceToExternref(receive()), list],
      irDynamic(),
    )!;
  }
  const args = argumentSources.map((argument) =>
    builder.emitCoerceToExternref(functionObjectDynamicValue(cx.lowerExpression(argument), argument, cx)),
  );
  return callFunctionObject(builder, callee, receive(), args, prototypeMethod);
}

function namedMemberRead(builder: IrFunctionBuilder, receiver: IrValueId, name: string): IrValueId {
  const key = builder.emitBox(builder.emitStringConst(name), irDynamic(JS_TAG_IDS.String));
  return builder.emitDynMemberGet(receiver, key);
}

/** The residual method is looked up after the caller has committed its guarded state. */
export function callNativeMemberWithValues(
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  access: ts.PropertyAccessExpression,
  args: readonly IrValueId[] | (() => readonly IrValueId[]),
): IrValueId {
  const callee = namedMemberRead(builder, receiver, access.name.text);
  return callFunctionObject(
    builder,
    callee,
    receiver,
    typeof args === "function" ? args() : args,
    prototypeMethodCandidate(access),
  );
}

/** The call of the function value `callee` with its `this`, on the Prepared lane: each value of `args` an externref. */
export function callFunctionObject(
  builder: IrFunctionBuilder,
  callee: IrValueId,
  receiver: IrValueId,
  args: readonly IrValueId[],
  prototypeMethod?: string,
): IrValueId {
  const result = builder.emitCall(
    irClosureMethodReference(args.length),
    [builder.emitCoerceToExternref(receiver), builder.emitCoerceToExternref(callee), ...args],
    irDynamic(),
    prototypeMethod,
  );
  // invariant (producer-promise): the dispatcher's contract has a result — #4502.
  if (result === null) throw new Error("native closure call returned void");
  return result;
}

/** Calls it with undefined as `this`, and with dynamic values. */
export const callWithoutThis = (builder: IrFunctionBuilder, callee: IrValueId, args: readonly IrValueId[]): IrValueId =>
  callFunctionObject(
    builder,
    callee,
    builder.emitDynUndefined(),
    args.map((value) => builder.emitCoerceToExternref(value)),
  );

/** The same per-AST proof is required on expression and discarded call paths. */
export function isPreparedFunctionObjectAccess(
  access: ts.Expression,
  plans: ReadonlyMap<ts.Identifier, IrTopLevelFunctionValueLoweringPlan> | undefined,
): access is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return (
    (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) &&
    ts.isIdentifier(access.expression) &&
    plans?.get(access.expression)?.objectReceiver === true
  );
}

/**
 * (#7106 census arm 3) `F.p.x = v`: the receiver `F.p` is a dynamic member get
 * on the planned, boxed function object `F`, so the write is the same dynamic
 * member write as `F.x = v`.
 */
export function isPreparedFunctionObjectChainedWrite(
  receiver: ts.Expression,
  plans: ReadonlyMap<ts.Identifier, IrTopLevelFunctionValueLoweringPlan> | undefined,
): boolean {
  return (
    ts.isPropertyAccessExpression(receiver) &&
    ts.isIdentifier(receiver.expression) &&
    plans?.get(receiver.expression)?.objectReceiver === true
  );
}

export function lowerFunctionObjectPropertyWrite(
  receiver: IrValueId,
  name: string,
  source: ts.Expression,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  if (cx.dynamicCarrierIsExternref()) {
    const key = cx.builder.emitCoerceToExternref(cx.builder.emitStringConst(name));
    const result = cx.lowerExpression(source);
    const value = functionObjectDynamicValue(result, source, cx);
    const externalReceiver = cx.builder.emitCall(
      irRuntimeFuncRef(IR_DYN_CALL_VALUE_FN),
      [receiver],
      irVal({ kind: "externref" }),
    );
    const externalValue = cx.builder.emitCall(
      irRuntimeFuncRef(IR_DYN_CALL_VALUE_FN),
      [value],
      irVal({ kind: "externref" }),
    );
    if (externalReceiver === null || externalValue === null) throw new Error("native write projection returned void");
    cx.builder.emitCall(irRuntimeFuncRef("__extern_set_strict"), [externalReceiver, key, externalValue], null);
    return result;
  }
  const key = cx.builder.emitBox(cx.builder.emitStringConst(name), irDynamic(JS_TAG_IDS.String));
  const result = cx.lowerExpression(source);
  const value = functionObjectDynamicValue(result, source, cx);
  cx.builder.emitDynMemberSet(receiver, key, value);
  return result;
}
