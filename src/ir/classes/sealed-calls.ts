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
import { type LiftedFunctionHost, liftSourceBody } from "../functions/lifted-helper-function.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { spelledKey } from "./general-uses.js";
import type { SealedCallable } from "./sealed-callables.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import type { SealedFacts } from "./sealed-facts.js";
import type { SealedCall, SealedTarget } from "./sealed-invocations.js";
import type { Access } from "../analysis/object-flow/source-index.js";
import { chainedResults, commonStorage } from "./sealed-results.js";
import { DYNAMIC, type SealedShapes, type SlotStorage, type StructShape } from "./sealed-shapes.js";
import type { InPlaceFunction } from "../functions/in-place-callback.js";
import { fromContent, intoContent, isInstance, unboxed } from "./sealed-values.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import { throwUnlessInstance } from "./present-values.js";

/** The types of a function's own body. */
export interface SealedSignature {
  readonly self: SlotStorage | undefined;
  readonly parameters: readonly SlotStorage[];
  readonly result: SlotStorage | undefined;
}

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

/** (#10795) `hasIdleObject`: nothing runs the function object, which then needs no way to the body. */
export interface SharedBody extends SealedBody {
  readonly hasIdleObject: boolean;
}

export type SealedBodies = ReadonlyMap<SealedCallable, SealedBody>;

/** The body of each function that a direct call, `new` the read of a getter or the store of a setter of the program runs. */
export function sealedBodies(
  facts: SealedFacts,
  shapes: SealedShapes,
  identityOf: (callable: SealedCallable) => IrFunctionIdentity,
  isStrict: (code: ts.FunctionLikeDeclaration) => boolean,
  isOperator: (call: ts.CallExpression) => boolean,
  numbersAt: (place: ts.Node | undefined) => IrType | undefined,
): SealedBodies {
  const passed = (type: FieldType, place: ts.Node | undefined): SlotStorage => {
    const numbers = numbersAt(place);
    return numbers ? { kind: "numbers", type: numbers } : passedStorage(type, shapes);
  };
  const resultOf = ({ fn, result }: SealedCallable): SlotStorage | undefined => result && passed(result, fn);
  const chained = chainedResults(facts, resultOf, isStrict, isOperator);
  const bodyOf = (callable: SealedCallable): SealedBody => {
    const { fn, self, parameters } = callable;
    const names = api.isClassLike(fn) ? [] : fn.parameters;
    const result = resultOf(callable);
    const signature = {
      self: self && passedStorage(self, shapes),
      parameters: parameters.map((type, index) => passed(type, names[index])),
      // Where one of the results in a chain has the kind `numbers`, all have.
      result: result?.kind === "numbers" ? result : (chained.get(callable) ?? result),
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
  /** The array that goes to a parameter of the kind `numbers`, in its own form. */
  numbers(source: ts.Expression, type: IrType): IrValueId;
  /** The [[Get]] of the method on null or undefined, which throws. */
  readMethod(key: string, receiver: IrValueId): void;
  /** Calls the function object with undefined as `this`. */
  callFunction(callee: IrValueId, args: readonly IrValueId[]): IrValueId;
  /**
   * (#10780) What runs the body of the function literal `fn` on dynamic values in place of its call, if it may, and gives
   * what the caller reads of the answer.
   */
  inPlace(fn: ts.Expression): InPlaceFunction | undefined;
  /** Throws what a call of undefined does. */
  throwNotCallable(): IrValueId;
}

/**
 * The value before the dot of a method call, an instance of `target`, once the [[Get]] of the method has thrown for
 * undefined and null.
 */
export function receiverOf(
  access: Access,
  { mayBeNullish }: Pick<SealedCall, "mayBeNullish">,
  target: StructShape,
  builder: IrFunctionBuilder,
  { value, readMethod }: SealedCallSource,
): IrValueId {
  const receiver = value(access.expression);
  if (!mayBeNullish) return receiver;
  return throwUnlessInstance(builder, receiver, target, () => readMethod(spelledKey(access)!, receiver));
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

/** `methodAt`: the value that a method's access finds on a receiver that is there. */
export function sealedCallLowering(
  calls: ReadonlyMap<ts.CallExpression, SealedCall>,
  shapes: SealedShapes,
  bodies: SealedBodies,
  methodAt: (access: Access, builder: IrFunctionBuilder, receiver: IrValueId) => IrValueId,
): SealedCallLowering {
  return (call, builder, source) => {
    const known = calls.get(call);
    // Only a body has its inputs at hand, and not the code of the function object, which runs for other calls.
    const own = ownInputs.get(builder);
    if (!known || ((known.args === "own" || known.self === "own") && !own)) return undefined;
    const { access, place, lacksMethod } = known;
    const receiver = access && receiverOf(access, known, shapes.root, builder, source);
    // The arguments can store the method, which is too late for this call.
    const isAbsent =
      lacksMethod === "until stored"
        ? emitNullishTest(builder, place ? source.value(place) : methodAt(access!, builder, receiver!))
        : undefined;
    const selfOf = (self: SealedCall["self"]): IrValueId | undefined => {
      if (self === "own") return own!.self;
      return self && self === access?.expression ? receiver : self && source.value(self);
    };
    const self = selfOf(known.self);
    const [first, ...others] = known.targets;
    const parameters = first && bodies.get(first.callable)!.signature.parameters;
    const given =
      known.args === "own"
        ? own!.parameters
        : known.args.map((arg, index) => {
            const storage = parameters?.[index];
            return storage?.kind === "numbers" ? source.numbers(arg, storage.type) : source.value(arg);
          });
    const run = (target: SealedTarget | undefined): IrValueId => {
      const result = target
        ? runBody(builder, bodies.get(target.callable)!, self, given)
        : builder.emitDynUndefined(JS_TAG_IDS.Undefined);
      if (known.after) runBody(builder, bodies.get(known.after)!, self, []);
      return result;
    };
    if (others.length === 0 && lacksMethod === "never") return run(first);
    const result = commonStorage(known.targets.map(({ callable }) => bodies.get(callable)!.signature.result));
    const throwAbsent = () => intoContent(builder, source.throwNotCallable(), result);
    const from = (index: number): IrValueId => {
      const target = known.targets[index];
      if (!target) return throwAbsent();
      const ofTarget = () => intoContent(builder, run(target), result);
      if (index === others.length && lacksMethod !== "on others") return ofTarget();
      return builder.emitIfElseValue(
        isOneOf(builder, receiver!, target.receivers, shapes),
        ofTarget,
        () => from(index + 1),
        result.type,
      );
    };
    const called = isAbsent
      ? builder.emitIfElseValue(isAbsent, throwAbsent, () => from(0), result.type, "then")
      : from(0);
    return fromContent(builder, called, result);
  };
}

const callBody = (
  builder: IrFunctionBuilder,
  target: IrFuncRef,
  args: readonly IrValueId[],
  { result }: SealedSignature,
): IrValueId | null => builder.emitCall(target, args, result ? result.type : null);

/**
 * The code of the function object, which ends with it: `this` is a dynamic value, and so are the result and the arguments,
 * except where the contract of a declaration names the type of one.
 */
export function runFromEntry(
  builder: IrFunctionBuilder,
  body: IrFuncRef,
  { signature, hasIdleObject }: SharedBody,
  args: readonly IrValueId[],
  resultType: IrType | null,
  readThis: () => IrValueId,
): void {
  if (hasIdleObject) {
    builder.terminate({ kind: "unreachable" });
    return;
  }
  const values = signature.self ? [readThis(), ...args] : args;
  const contents = inputsOf(signature).map((storage, index) => intoContent(builder, values[index]!, storage));
  const value = givenBy(builder, signature, callBody(builder, body, contents, signature));
  const given = signature.result?.kind === "numbers" ? value : intoContent(builder, value, DYNAMIC);
  builder.terminate({ kind: "return", values: resultType ? [unboxed(builder, given, resultType)] : [] });
}

/** What a closure's entry takes from the code around the closure. */
interface SealedEntryOptions {
  readonly readThis: (builder: IrFunctionBuilder) => IrValueId;
  readonly isOnlyCalledDirectly: boolean | undefined;
}

/** The entry (`runFromEntry`) of a closure: a function of its own with the closure's contract. */
export function liftSealedEntry(
  body: IrFuncRef,
  closure: IrClosureSignature,
  sealed: SharedBody,
  host: LiftedFunctionHost,
  { readThis, isOnlyCalledDirectly }: SealedEntryOptions,
): IrFuncRef {
  const parameters = closure.params.map((type, index) => [`__argument_${index}`, type] as const);
  // (#9173) A closure whose every call is known can give a number as it is.
  const result = closure.returnType ?? irDynamic();
  const lower = (builder: IrFunctionBuilder, args: readonly IrValueId[]): void =>
    runFromEntry(builder, body, sealed, args, result, () => readThis(builder));
  const name = `${body.name}__entry`;
  return irUnitFuncRef(liftSourceBody(host, name, parameters, [result], lower, closure, [], isOnlyCalledDirectly));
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
