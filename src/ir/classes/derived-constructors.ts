// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8167) A derived class's [[Construct]] on the Prepared path (§10.2.2 with [[ConstructorKind]] derived): its
 * function object's trampoline (`function-declaration-values.ts`) holds the class's heritage, read once at its
 * definition (`class-values.ts`), as its one capture. The constructor's [[Prototype]] is linked to the same value
 * (`__ir_class_heritage`), and the realm makes no source closure's [[Prototype]] writable, so the capture is
 * GetSuperConstructor's answer (§13.3.7.2).
 *
 * `new` makes the new object from new.target's `prototype` before the trampoline runs (`dynamicConstruct`), the one
 * OrdinaryCreateFromConstructor the base of the chain would make; `super(…)` hands it to the parent as its `this`
 * (`__ir_super_construct`, `dynamic-class-heritage.ts`), whose answer is bound as the derived `this`.
 *
 * - Without a `constructor`, the class's own is `constructor(...args) { super(...args); }` (§15.7.14 step 14.a), run
 *   by the trampoline itself over every argument, without the array iterator.
 * - With one, its unit leads with the frame (`leadingDerivedFrame`): the heritage, the new object and the record of
 *   the `this` binding, unbound until `super(…)` binds it (BindThisValue, §9.1.1.3.1), read through
 *   {@link derivedThisRead}. A record, not a ref cell: the unit's parameters are carriers. The trampoline completes
 *   the call (§10.2.2 steps 10–12): an object result replaces `this`, `undefined` answers it, and any other value is
 *   a TypeError.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import {
  IR_CLOSURE_ARGUMENTS,
  IR_CLOSURE_EXTRAS_VECTOR,
  irClosureVectorReference,
} from "../core/closure-invocation-callables.js";
import { throwRealmError } from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { instanceInitializerName, runInitializer } from "./class-initializer-units.js";
import type { ClassValueResolver } from "./class-values.js";
import { DERIVED_RESULT_HELPER, SUPER_CONSTRUCT_HELPER } from "../program/dynamic-realm-calls.js";

const DYNAMIC: IrType = irDynamic();
const EXTERNAL = irVal({ kind: "externref" });
const NUMBER = irVal({ kind: "f64" });

/**
 * The scope names of a derived constructor's frame: its heritage, the object `new` made, and the record of its `this`
 * binding, a null-prototype object the realm holds and no code reads but this module's.
 */
const HERITAGE = "super";
const NEW_OBJECT = "super.object";
const THIS_RECORD = "super.this";

/** The expression of a class's `extends` clause without its parentheses, `null` included; none for a base class. */
export function classHeritage(node: ts.ClassLikeDeclaration): ts.Expression | undefined {
  const heritage = node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  return heritage && skipOuterExpressions(heritage.expression);
}

/** A derived class's explicit `constructor`, whose unit leads with the derived frame. */
export function isDerivedConstructor(fn: ts.Node): fn is ts.ConstructorDeclaration {
  return ts.isConstructorDeclaration(fn) && ts.isClassLike(fn.parent) && classHeritage(fn.parent) !== undefined;
}

/** The part of a member unit's contract {@link isDerivedConstructor} decides: the frame, and a result always. */
export function derivedConstructorContract(fn: ts.Node): { readonly leadingDerivedFrame?: true } {
  return isDerivedConstructor(fn) ? { leadingDerivedFrame: true } : {};
}

/**
 * Whether `fn`'s unit leads with the derived frame: a derived constructor that is its class value's unit. The legacy
 * class shape's constructor (`_init`, which `initShape` names) takes its instance and its parent's `_init` instead.
 */
export const takesDerivedFrame = (fn: ts.Node, initShape: unknown): boolean =>
  initShape === undefined && isDerivedConstructor(fn);

/** The types of a derived constructor's leading frame parameters ({@link derivedFrameParameters}). */
export const DERIVED_FRAME: readonly IrType[] = [DYNAMIC, DYNAMIC, DYNAMIC];

/** The scope entries of a derived constructor's leading frame parameters, which its scope starts with. */
export function derivedFrameParameters(builder: IrFunctionBuilder) {
  const local = (name: string, type: IrType) => ({ kind: "local" as const, value: builder.addParam(name, type), type });
  return [
    [HERITAGE, local("__heritage", DYNAMIC)],
    [NEW_OBJECT, local("__new_object", DYNAMIC)],
    [THIS_RECORD, local("__this", DYNAMIC)],
  ] as const;
}

/** The record of a derived constructor's `this` binding, where `scope` is a derived constructor's. */
export const derivedThisRecord = (scope: FrameScope): IrValueId | undefined => scope.get(THIS_RECORD)?.value;

const thisKey = (builder: IrFunctionBuilder) => builder.emitCoerceToExternref(builder.emitStringConst("this"));

/** The bound `this` of a record, `undefined` while unbound. */
function boundThis(builder: IrFunctionBuilder, record: IrValueId): IrValueId {
  const carrier = builder.emitCoerceToExternref(record);
  return builder.emitCall(irIntrinsicFuncRef("js.object.get"), [carrier, thisKey(builder), carrier], DYNAMIC)!;
}

/** ResolveThisBinding of a derived constructor (§9.1.1.3.4): a ReferenceError while `super(…)` has not run. */
export function derivedThisRead(builder: IrFunctionBuilder, record: IrValueId): IrValueId {
  const value = boundThis(builder, record);
  throwReferenceErrorIf(
    builder,
    value,
    "unbound",
    "Must call super constructor in derived class before accessing 'this'",
  );
  return value;
}

export type FrameScope = ReadonlyMap<string, { readonly kind: string; readonly value?: IrValueId }>;

interface DerivedConstructorHost {
  readonly scope: FrameScope;
  readonly builder: IrFunctionBuilder;
  readonly resolver?: ClassValueResolver;
}

/**
 * `super(…args)` in a derived constructor (§13.3.7.1): the arguments in order, then the parent's [[Construct]] of the
 * new object, then BindThisValue, a ReferenceError where `this` is already bound, then (#8336) the class's instance
 * fields on it (step 12). Its value is the bound `this`. Undefined outside a derived constructor's frame.
 */
export function derivedSuperCall(
  expr: ts.CallExpression,
  { scope, builder, resolver }: DerivedConstructorHost,
  lowerArgument: (argument: ts.Expression) => IrValueId,
): IrValueId | undefined {
  const [heritage, object, record] = [HERITAGE, NEW_OBJECT, THIS_RECORD].map((name) => scope.get(name)?.value);
  if (heritage === undefined || object === undefined || record === undefined) return undefined;
  const args = expr.arguments.map((argument) => builder.emitCoerceToExternref(lowerArgument(argument)));
  const value = superConstruct(builder, heritage, object, argumentVector(builder, args));
  throwReferenceErrorIf(builder, boundThis(builder, record), "bound", "Super constructor may only be called once");
  const flags = builder.emitConst({ kind: "f64", value: FULL_DATA_DESCRIPTOR }, NUMBER);
  const [target, bound] = [record, value].map((each) => builder.emitCoerceToExternref(each));
  builder.emitCall(irIntrinsicFuncRef("js.object.define-data"), [target!, thisKey(builder), bound!, flags], null);
  const node = ts.findAncestor(expr, ts.isClassLike)!;
  const initializer =
    resolver!.sourceCallableUnit!(node).initializers?.instance ?? scope.get(instanceInitializerName(node))?.value;
  if (initializer !== undefined) runInitializer(builder, initializer, [value]);
  return value;
}

/**
 * The trampoline's [[Construct]] of a derived class with a `constructor`: its unit's `call` with the frame, then the
 * completion of §10.2.2 steps 10–12.
 */
export function derivedConstruction(
  builder: IrFunctionBuilder,
  heritage: IrValueId,
  call: (frame: readonly IrValueId[]) => IrValueId,
): IrValueId {
  const object = builder.emitDynCurrentThis(true);
  const record = builder.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], DYNAMIC)!;
  const result = call([heritage, object, record]);
  const checked = builder.emitCall(irRuntimeFuncRef(DERIVED_RESULT_HELPER), [result], DYNAMIC)!;
  return builder.emitIfElseValue(
    builder.emitTagTest(checked, JS_TAG_IDS.Undefined),
    () => derivedThisRead(builder, record),
    () => checked,
    DYNAMIC,
  );
}

/** The trampoline's [[Construct]] of a derived class without a `constructor`: `super(...args)` over every argument. */
export function defaultDerivedConstruction(builder: IrFunctionBuilder, heritage: IrValueId): IrValueId {
  const object = builder.emitDynCurrentThis(true);
  const extras = builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_EXTRAS_VECTOR), [], EXTERNAL)!;
  // The extras alone may be none (no argument): joined to an empty vector, they are always a vector.
  const none = argumentVector(builder, []);
  const start = builder.emitConst({ kind: "f64", value: 0 }, NUMBER);
  const vector = builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENTS), [none, start, extras], EXTERNAL)!;
  return superConstruct(builder, heritage, object, vector);
}

/** A new argument vector of `args`: a vector holds at least one carrier, so an empty one holds one `undefined`. */
function argumentVector(builder: IrFunctionBuilder, args: readonly IrValueId[]): IrValueId {
  const carriers = args.length ? args : [builder.emitCoerceToExternref(builder.emitDynUndefined(JS_TAG_IDS.Undefined))];
  const count = builder.emitConst({ kind: "f64", value: args.length }, NUMBER);
  return builder.emitCall(irClosureVectorReference(carriers.length), [count, ...carriers], EXTERNAL)!;
}

const superConstruct = (builder: IrFunctionBuilder, heritage: IrValueId, object: IrValueId, vector: IrValueId) =>
  builder.emitCall(irRuntimeFuncRef(SUPER_CONSTRUCT_HELPER), [heritage, object, vector], DYNAMIC)!;

/** A ReferenceError with `message` where the `this` binding `value` (its record's, `undefined` unbound) is `when`. */
function throwReferenceErrorIf(
  builder: IrFunctionBuilder,
  value: IrValueId,
  when: "bound" | "unbound",
  message: string,
): void {
  const thrown = builder.collectBodyInstrs(() => throwRealmError("%ReferenceError%", message, builder));
  builder.emitIfStmt({
    cond: builder.emitTagTest(value, JS_TAG_IDS.Undefined),
    then: when === "unbound" ? thrown : [],
    else: when === "bound" ? thrown : [],
  });
}
