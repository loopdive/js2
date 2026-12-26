// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) Direct calls in a program with sealed constructors. A function that a proven call reaches
 * (`sealed-callables.ts`) has its body in a function of its own, which takes `this` and the parameters and gives the
 * result in the types that all calls and returns agree on. Such a call goes there. The function object keeps an entry
 * with the dynamic contract of every other one, which takes the values out of their dynamic form and calls the body.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { IrFunctionIdentity } from "../../shared/contracts/ir-identity.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../builder.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { type IrClosureSignature, irDynamic, type IrType } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import type { IrFunction } from "../nodes.js";
import { abortBody } from "../control-flow/abort-bodies.js";
import { hasTailCall, isReturnedCall } from "../functions/function-returns.js";
import { type LiftedFunctionHost, liftFunction } from "../functions/lifted-helper-function.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { functionAround, spelledKey } from "./general-uses.js";
import type { SealedCallable } from "./sealed-callables.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import { numberMathCallee } from "../realm/math-method-table.js";
import type { SealedFacts } from "./sealed-facts.js";
import type { SealedCall, SealedTarget } from "./sealed-invocations.js";
import type { Access } from "./sealed-places.js";
import type { ReferenceStorage, SealedShapes, SlotStorage } from "./sealed-shapes.js";
import { fromContent, intoContent, isInstance, unboxed } from "./sealed-values.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import { throwIfNullish } from "./present-values.js";

/** The types of a function's own body. */
export interface SealedSignature {
  readonly self: SlotStorage | undefined;
  readonly parameters: readonly SlotStorage[];
  readonly result: SlotStorage | undefined;
}

const DYNAMIC: SlotStorage = { kind: "dynamic", type: irDynamic() };

/** How a body for direct calls takes, gives and binds a value of the type. */
export function passedStorage(type: FieldType, { storageOf }: Pick<SealedShapes, "storageOf">): SlotStorage {
  const storage = storageOf(type);
  return storage.kind === "dynamic" ? DYNAMIC : storage;
}

export const inputsOf = ({ self, parameters }: SealedSignature): readonly SlotStorage[] => [
  ...(self ? [self] : []),
  ...parameters,
];
export const resultTypesOf = ({ result }: SealedSignature): readonly IrType[] => (result ? [result.type] : []);

/** The value a caller gets. */
const givenBy = (builder: IrFunctionBuilder, { result }: SealedSignature, content: IrValueId | null): IrValueId =>
  result ? fromContent(builder, content!, result) : builder.emitDynUndefined(JS_TAG_IDS.Undefined);

/** A function that direct calls run, as the compiled code has it. */
export interface SealedBody {
  readonly callable: SealedCallable;
  readonly signature: SealedSignature;
  readonly identity: IrFunctionIdentity;
}

export type SealedBodies = ReadonlyMap<SealedCallable, SealedBody>;

/** The body of each function that a direct call, `new` or the read of a getter of the program runs. */
export function sealedBodies(
  facts: SealedFacts,
  shapes: SealedShapes,
  identityOf: (callable: SealedCallable) => IrFunctionIdentity,
  isStrict: (code: ts.FunctionLikeDeclaration) => boolean,
): SealedBodies {
  const passed = (type: FieldType): SlotStorage => passedStorage(type, shapes);
  // §15.10: strict code gives up its frame for a call it returns. A result that changed its form would need the frame.
  const isMath = ({ expression }: ts.CallExpression): boolean =>
    numberMathCallee(expression) !== undefined && facts.readsBuiltIn(expression);
  const kept = new Set(
    [...facts.bodies.keys()].filter(({ fn }) => !api.isClassLike(fn) && hasTailCall(fn, isStrict(fn), isMath)),
  );
  for (const { calls } of new Set([facts, ...facts.bodies.values()]))
    for (const [call, { targets }] of calls)
      if (isReturnedCall(call) && isStrictAround(call, isStrict))
        for (const { callable } of targets) kept.add(callable);
  const bodyOf = (callable: SealedCallable): SealedBody => {
    const { self, parameters, result } = callable;
    const signature = {
      self: self && passed(self),
      parameters: parameters.map(passed),
      result: kept.has(callable) ? DYNAMIC : result && passed(result),
    };
    return { callable, signature, identity: identityOf(callable) };
  };
  return new Map([...facts.bodies.keys()].map((callable) => [callable, bodyOf(callable)]));
}

/** Calls the body with a site's values. An argument that the call lacks is undefined, and one too many is dropped. */
export function runBody(
  builder: IrFunctionBuilder,
  { signature, identity }: SealedBody,
  self: IrValueId | undefined,
  given: readonly IrValueId[],
): IrValueId {
  const args = signature.parameters.map((storage, index) =>
    intoContent(builder, given[index] ?? builder.emitDynUndefined(JS_TAG_IDS.Undefined), storage),
  );
  if (signature.self) args.unshift(intoContent(builder, self!, signature.self));
  return givenBy(builder, signature, callBody(builder, irUnitFuncRef(identity), args, signature));
}

/** The body of a function that nothing can make. */
export function unreachedBody({ identity, signature }: SealedBody, allocations: AllocSiteRegistry): IrFunction {
  const builder = new IrFunctionBuilder(identity, resultTypesOf(signature), false, allocations);
  inputsOf(signature).forEach(({ type }, index) => builder.addParam(`__input_${index}`, type));
  return abortBody(builder, undefined);
}

/** What the call site's lowering supplies. */
export interface SealedCallSource {
  /** The dynamic value of an expression. */
  value(source: ts.Expression): IrValueId;
  /** The [[Get]] of the method on null or undefined, which throws. */
  readMethod(key: string, receiver: IrValueId): void;
  /** Throws what a call of undefined does. */
  throwNotCallable(): IrValueId;
}

/** The value before the dot of a method call, once the [[Get]] of the method has thrown for undefined and null. */
export function receiverOf(
  access: Access,
  { mayBeNullish }: Pick<SealedCall, "mayBeNullish">,
  builder: IrFunctionBuilder,
  { value, readMethod }: SealedCallSource,
): IrValueId {
  const receiver = value(access.expression);
  if (!mayBeNullish) return receiver;
  return throwIfNullish(builder, receiver, () => readMethod(spelledKey(access)!, receiver));
}

/** Lowers a call whose function is known, or gives undefined where it is not. */
export type SealedCallLowering = (
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  source: SealedCallSource,
) => IrValueId | undefined;

/** The inputs of a body, which its code can hand on: as its `arguments`, and its `this` with `super(…)`. */
const ownInputs = new WeakMap<IrFunctionBuilder, ReturnType<typeof enterSealedBody>>();

/** Whether the value is an instance of one of the constructors. */
export function isOneOf(
  builder: IrFunctionBuilder,
  value: IrValueId,
  makers: readonly SealedConstructor[],
  { of }: SealedShapes,
): IrValueId {
  const [first, ...others] = makers.map((maker) => () => isInstance(builder, value, of.get(maker)!.shape));
  return others.reduce(
    (found, test) => builder.emitIfElseValue(found, () => found, test, builder.typeOf(found)),
    first!(),
  );
}

export function sealedCallLowering(
  calls: ReadonlyMap<ts.CallExpression, SealedCall>,
  shapes: SealedShapes,
  bodies: SealedBodies,
): SealedCallLowering {
  return (call, builder, source) => {
    const known = calls.get(call);
    // Only a body has its inputs at hand, and not the code of the function object, which runs for other calls.
    const own = ownInputs.get(builder);
    if (!known || ((known.args === "own" || known.self === "own") && !own)) return undefined;
    const { access } = known;
    const receiver = access && receiverOf(access, known, builder, source);
    const selfOf = (self: SealedCall["self"]): IrValueId | undefined => {
      if (self === "own") return own!.self;
      return self && self === access?.expression ? receiver : self && source.value(self);
    };
    const self = selfOf(known.self);
    const given = known.args === "own" ? own!.parameters : known.args.map(source.value);
    const run = ({ callable }: SealedTarget): IrValueId => {
      const result = runBody(builder, bodies.get(callable)!, self, given);
      if (known.after) runBody(builder, bodies.get(known.after)!, self, []);
      return result;
    };
    const [first, ...others] = known.targets;
    if (others.length === 0 && !known.mayLackMethod) return run(first!);
    const result = commonStorage(known.targets.map(({ callable }) => bodies.get(callable)!.signature.result));
    const from = (index: number): IrValueId => {
      const target = known.targets[index];
      if (!target) return intoContent(builder, source.throwNotCallable(), result);
      const ofTarget = () => intoContent(builder, run(target), result);
      if (index === others.length && !known.mayLackMethod) return ofTarget();
      return builder.emitIfElseValue(
        isOneOf(builder, receiver!, target.receivers, shapes),
        ofTarget,
        () => from(index + 1),
        result.type,
      );
    };
    return fromContent(builder, from(0), result);
  };
}

/** What holds the result of each target: a type of its own where all agree, up to null and undefined. */
function commonStorage(results: readonly (SlotStorage | undefined)[]): SlotStorage {
  const [first, ...others] = results;
  if (!first || first.kind === "dynamic") return DYNAMIC;
  if (first.kind === "optional-f64")
    return others.every((other) => other?.kind === first.kind && other.absent === first.absent) ? first : DYNAMIC;
  if (first.kind !== "reference") return others.every((other) => other?.kind === first.kind) ? first : DYNAMIC;
  const isOneClass = (each: SlotStorage | undefined): each is ReferenceStorage =>
    each?.kind === "reference" && each.classId === first.classId;
  if (!others.every(isOneClass)) return DYNAMIC;
  const absences = new Set([first, ...others].map(({ absent }) => absent).filter((absent) => absent !== "never"));
  return { ...first, absent: absences.size > 1 ? "both" : ([...absences][0] ?? "never") };
}

function isStrictAround(call: ts.Node, isStrict: (code: ts.FunctionLikeDeclaration) => boolean): boolean {
  const fn = functionAround(call);
  return fn !== undefined && isStrict(fn as ts.FunctionLikeDeclaration);
}

const callBody = (
  builder: IrFunctionBuilder,
  target: IrFuncRef,
  args: readonly IrValueId[],
  { result }: SealedSignature,
): IrValueId | null => builder.emitCall(target, args, result ? result.type : null);

/**
 * The entry of the function object: `this` is a dynamic value, and so are the result and the arguments, except where the
 * contract of a declaration names the type of one.
 */
export function callFromEntry(
  builder: IrFunctionBuilder,
  body: IrFuncRef,
  signature: SealedSignature,
  args: readonly IrValueId[],
  readThis: () => IrValueId,
): IrValueId {
  const values = signature.self ? [readThis(), ...args] : args;
  const contents = inputsOf(signature).map((storage, index) => intoContent(builder, values[index]!, storage));
  const value = givenBy(builder, signature, callBody(builder, body, contents, signature));
  return intoContent(builder, value, DYNAMIC);
}

/** What a closure's entry takes from the code around the closure. */
interface SealedEntryOptions {
  readonly readThis: (builder: IrFunctionBuilder) => IrValueId;
  readonly isOnlyCalledDirectly: boolean | undefined;
}

/** The entry (`callFromEntry`) of a closure: a function of its own with the closure's contract. */
export function liftSealedEntry(
  body: IrFuncRef,
  closure: IrClosureSignature,
  signature: SealedSignature,
  host: LiftedFunctionHost,
  { readThis, isOnlyCalledDirectly }: SealedEntryOptions,
): IrFuncRef {
  const parameters = closure.params.map((type, index) => [`__argument_${index}`, type] as const);
  // (#9173) A closure whose every call is known can give a number as it is.
  const result = closure.returnType ?? irDynamic();
  const fill = (builder: IrFunctionBuilder, args: readonly IrValueId[]): readonly IrValueId[] => [
    unboxed(
      builder,
      callFromEntry(builder, body, signature, args, () => readThis(builder)),
      result,
    ),
  ];
  return liftFunction(host, `${body.name}__entry`, parameters, [result], fill, closure, [], isOnlyCalledDirectly);
}

/**
 * Binds the body's inputs as the values its code reads, and makes its returns give the result's type. The parameters
 * can be more than the function names: the others are those it hands on.
 */
export function enterSealedBody(
  builder: IrFunctionBuilder,
  signature: SealedSignature,
  inputs: readonly IrValueId[],
): { readonly self: IrValueId | undefined; readonly parameters: readonly IrValueId[] } {
  const values = inputsOf(signature).map((storage, index) => fromContent(builder, inputs[index]!, storage));
  const { result } = signature;
  builder.convertReturns((value) => (result && value !== null ? intoContent(builder, value, result) : null));
  const [self, parameters] = signature.self ? [values[0], values.slice(1)] : [undefined, values];
  const own = { self, parameters };
  ownInputs.set(builder, own);
  return own;
}
