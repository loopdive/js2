// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8167) A derived class's [[Construct]] on the Prepared path (§10.2.2 with [[ConstructorKind]] derived): its
 * function object's trampoline (`function-declaration-values.ts`) holds the class's heritage, read once at its
 * definition (`class-values.ts`), as its first capture; the second is (#8356) the class's record, where it has one. The
 * constructor's [[Prototype]] is linked to the heritage too (`__ir_class_heritage`), so the capture is
 * GetSuperConstructor's answer (§13.3.7.2). (#9189) Only a program that changes prototypes asks the link instead
 * ({@link parentSource}).
 *
 * `new` makes the new object from new.target's `prototype` before the trampoline runs (`dynamicConstruct`), the one
 * OrdinaryCreateFromConstructor the base of the chain would make; `super(…)` hands it and new.target to the parent's
 * construction (`__ir_super_construct`, `dynamic-class-heritage.ts`), whose answer is bound as the derived `this`.
 *
 * (#8901) An arrow in the constructor captures what it uses of the frame (`superBindings`, `arrowInheritedBindings`), so
 * `this` and `super(…)` mean the same there, also after the construction ended.
 *
 * - Without a `constructor`, the class's own is `constructor(...args) { super(...args); }` (§15.7.14 step 14.a), run
 *   by the trampoline itself over every argument, without the array iterator.
 * - With one, its unit leads with the frame (`leadingDerivedFrame`): the heritage, the new object, new.target and the
 *   record of the `this` binding, unbound until `super(…)` binds it (BindThisValue, §9.1.1.3.1), read through
 *   {@link derivedThisRead}. A record, not a ref cell: the unit's parameters are carriers. The trampoline completes
 *   the call (§10.2.2 steps 10–12): an object result replaces `this`, `undefined` answers it, and any other value is
 *   a TypeError.
 */
import { ts } from "../../ts-api.js";
import type { IrFromAstResolver } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import {
  IR_CLOSURE_ARGUMENTS,
  IR_CLOSURE_EXTRAS_VECTOR,
  irClosureVectorReference,
} from "../core/closure-invocation-callables.js";
import { throwRealmError } from "../functions/function-object-lowering.js";
import { hasSpreadArgument } from "../functions/counted-arguments.js";
import { spreadArgumentList } from "../functions/spread-arguments.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { emitRecord, recordSlot, setRecordSlot } from "../objects/realm-record.js";
import { isDerivedConstructor } from "../../shared/class-syntax.js";
import { NEW_TARGET } from "../../shared/new-target-reads.js";
import { instanceInitializerName, runInitializer } from "./class-initializer-units.js";
import { classRecordName } from "./class-record.js";
import type { ClassValueResolver } from "./class-values.js";
import { DERIVED_RESULT_HELPER, SUPER_CONSTRUCT_HELPER } from "../program/dynamic-realm-calls.js";

const DYNAMIC: IrType = irDynamic();
const EXTERNAL = irVal({ kind: "externref" });
const NUMBER = irVal({ kind: "f64" });

/**
 * The scope names of a derived constructor's frame: its {@link parentSource}, the object `new` made, its
 * {@link NEW_TARGET}, and the record of its `this` binding (`realm-record.ts`).
 */
const PARENT_SOURCE = "super";
const NEW_OBJECT = "super.object";
export const THIS_RECORD = "super.this";

/** The scope entries an arrow captures for the `this` of the code around it. */
export const THIS_BINDINGS = ["this", THIS_RECORD] as const;
const THIS_SLOT = "this";

/** The frame in order: each entry's scope name and its parameter's. */
const FRAME = [
  [PARENT_SOURCE, "__heritage"],
  [NEW_OBJECT, "__new_object"],
  [NEW_TARGET, "__new_target"],
  [THIS_RECORD, "__this"],
] as const;

export const DERIVED_FRAME_NAMES: readonly string[] = FRAME.map(([name]) => name);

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
export const DERIVED_FRAME: readonly IrType[] = FRAME.map(() => DYNAMIC);

/** The scope entries of a derived constructor's leading frame parameters, which its scope starts with. */
export const derivedFrameParameters = (builder: IrFunctionBuilder) =>
  FRAME.map(
    ([name, parameter]) =>
      [name, { kind: "local" as const, value: builder.addParam(parameter, DYNAMIC), type: DYNAMIC }] as const,
  );

/** The record of a derived constructor's `this` binding, where `scope` is a derived constructor's. */
export const derivedThisRecord = (scope: FrameScope): IrValueId | undefined => scope.get(THIS_RECORD)?.value;

/** ResolveThisBinding of a derived constructor (§9.1.1.3.4): a ReferenceError while `super(…)` has not run. */
export function derivedThisRead(builder: IrFunctionBuilder, record: IrValueId): IrValueId {
  const value = recordSlot(builder, record, THIS_SLOT);
  throwReferenceErrorIf(
    builder,
    value,
    "unbound",
    "Must call super constructor in derived class before accessing 'this'",
  );
  return value;
}

export type FrameScope = ReadonlyMap<string, { readonly kind: string; readonly value?: IrValueId }>;

type PrototypeResolver = Pick<IrFromAstResolver, "changesPrototypes"> | undefined;

/**
 * (#9189) What {@link superConstructor} reads a derived class's parent from: the `heritage` of its definition, or, where
 * the program may change the constructor's [[Prototype]], the constructor itself.
 */
export const parentSource = (heritage: IrValueId, ownConstructor: () => IrValueId, resolver: PrototypeResolver) =>
  resolver?.changesPrototypes?.() ? ownConstructor() : heritage;

/** GetSuperConstructor (§13.3.7.2) of the {@link parentSource} `source`, which `super(…)` takes before its arguments. */
const superConstructor = (builder: IrFunctionBuilder, source: IrValueId, resolver: PrototypeResolver) =>
  resolver?.changesPrototypes?.()
    ? builder.emitCall(irIntrinsicFuncRef("js.object.get-prototype-of"), [source], DYNAMIC)!
    : source;

interface DerivedConstructorHost {
  readonly builder: IrFunctionBuilder;
  readonly scope: FrameScope;
  readonly resolver?: ClassValueResolver & PrototypeResolver;
}

/**
 * `super(…args)` in a derived constructor (§13.3.7.1): the parent, the arguments in order, then the parent's
 * [[Construct]] of the new object, then BindThisValue, a ReferenceError where `this` is already bound, then (#8336) the class's instance
 * fields on it (step 12). Its value is the bound `this`. Undefined outside a derived constructor's frame.
 */
export function derivedSuperCall(
  expr: ts.CallExpression,
  { builder, scope, resolver }: DerivedConstructorHost,
  lowerArgument: (argument: ts.Expression) => IrValueId,
): IrValueId | undefined {
  const frame = DERIVED_FRAME_NAMES.map((name) => scope.get(name)?.value);
  if (frame.includes(undefined)) return undefined;
  const [source, object, newTarget, record] = frame as [IrValueId, IrValueId, IrValueId, IrValueId];
  const parent = superConstructor(builder, source, resolver);
  const args = hasSpreadArgument(expr)
    ? spreadArgumentList(builder, expr.arguments, lowerArgument)
    : argumentVector(
        builder,
        expr.arguments.map((argument) => builder.emitCoerceToExternref(lowerArgument(argument))),
      );
  const value = superConstruct(builder, [parent, object, newTarget, args]);
  const bound = recordSlot(builder, record, THIS_SLOT);
  throwReferenceErrorIf(builder, bound, "bound", "Super constructor may only be called once");
  setRecordSlot(builder, record, THIS_SLOT, value);
  const node = ts.findAncestor(expr, ts.isClassLike)!;
  const initializer =
    resolver!.sourceCallableUnit!(node).initializers?.instance ?? scope.get(instanceInitializerName(node))?.value;
  if (initializer !== undefined) runInitializer(builder, initializer, value, scope.get(classRecordName(node))?.value);
  return value;
}

/**
 * The trampoline's [[Construct]] of a derived class with a `constructor`: its unit's `call` with the frame, then the
 * completion of §10.2.2 steps 10–12.
 */
export function derivedConstruction(
  builder: IrFunctionBuilder,
  source: IrValueId,
  newTarget: IrValueId,
  call: (frame: readonly IrValueId[]) => IrValueId,
): IrValueId {
  const object = builder.emitDynCurrentThis(true);
  const record = emitRecord(builder);
  const result = call([source, object, newTarget, record]);
  const checked = builder.emitCall(irRuntimeFuncRef(DERIVED_RESULT_HELPER), [result], DYNAMIC)!;
  return builder.emitIfElseValue(
    builder.emitTagTest(checked, JS_TAG_IDS.Undefined),
    () => derivedThisRead(builder, record),
    () => checked,
    DYNAMIC,
  );
}

/** The trampoline's [[Construct]] of a derived class without a `constructor`: `super(...args)` over every argument. */
export function defaultDerivedConstruction(
  builder: IrFunctionBuilder,
  source: IrValueId,
  newTarget: IrValueId,
  resolver: PrototypeResolver,
): IrValueId {
  const object = builder.emitDynCurrentThis(true);
  const extras = builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_EXTRAS_VECTOR), [], EXTERNAL)!;
  // The extras alone may be none (no argument): joined to an empty vector, they are always a vector.
  const none = argumentVector(builder, []);
  const start = builder.emitConst({ kind: "f64", value: 0 }, NUMBER);
  const vector = builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENTS), [none, start, extras], EXTERNAL)!;
  return superConstruct(builder, [superConstructor(builder, source, resolver), object, newTarget, vector]);
}

/** A new argument vector of `args`: a vector holds at least one carrier, so an empty one holds one `undefined`. */
function argumentVector(builder: IrFunctionBuilder, args: readonly IrValueId[]): IrValueId {
  const carriers = args.length ? args : [builder.emitCoerceToExternref(builder.emitDynUndefined(JS_TAG_IDS.Undefined))];
  const count = builder.emitConst({ kind: "f64", value: args.length }, NUMBER);
  return builder.emitCall(irClosureVectorReference(carriers.length), [count, ...carriers], EXTERNAL)!;
}

const superConstruct = (
  builder: IrFunctionBuilder,
  operands: readonly [parent: IrValueId, object: IrValueId, newTarget: IrValueId, vector: IrValueId],
) => builder.emitCall(irRuntimeFuncRef(SUPER_CONSTRUCT_HELPER), operands, DYNAMIC)!;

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
