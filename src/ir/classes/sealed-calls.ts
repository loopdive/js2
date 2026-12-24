// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) Direct calls in a program with sealed constructors. A function that a proven call reaches
 * (`sealed-callables.ts`) has its body in a function of its own, which takes `this` and the parameters and gives the
 * result in the types that all calls and returns agree on. Such a call goes there. The function object keeps an entry
 * with the dynamic contract of every other one, which takes the values out of their dynamic form and calls the body.
 */
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, type IrType } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import { hasTailCall, isReturnedCall } from "../functions/function-returns.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { functionAround } from "./general-uses.js";
import type { SealedCall, SealedCallable, SealedFunction, SealedTarget } from "./sealed-callables.js";
import type { SealedConstructor } from "./sealed-facts.js";
import type { ReferenceStorage, SealedShapes, SlotStorage } from "./sealed-shapes.js";
import { fromContent, intoContent, isInstance } from "./sealed-values.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import { emitNullishTest } from "../control-flow/logical-select.js";

/** The types of a function's own body. */
export interface SealedSignature {
  readonly self: SlotStorage | undefined;
  readonly parameters: readonly SlotStorage[];
  readonly result: SlotStorage | undefined;
}

const DYNAMIC: SlotStorage = { kind: "dynamic", type: irDynamic() };

export const inputsOf = ({ self, parameters }: SealedSignature): readonly SlotStorage[] => [
  ...(self ? [self] : []),
  ...parameters,
];
export const resultTypesOf = ({ result }: SealedSignature): readonly IrType[] => (result ? [result.type] : []);

/** The value a caller gets. */
const givenBy = (builder: IrFunctionBuilder, { result }: SealedSignature, content: IrValueId | null): IrValueId =>
  result ? fromContent(builder, content!, result) : builder.emitDynUndefined(JS_TAG_IDS.Undefined);

/** What the call site's lowering supplies, in the order in which the call needs it. */
export interface SealedCallSource {
  receiver(): IrValueId;
  /** The [[Get]] of the method on a receiver that has none, which throws. */
  readMethod(receiver: IrValueId): void;
  argument(source: ts.Expression): IrValueId;
  /** Throws what a call of undefined does. */
  throwNotCallable(): IrValueId;
}

export interface SealedCallSites {
  /** The types of `fn`'s body, where it has one of its own. */
  signatureOf(fn: ts.Node): SealedSignature | undefined;
  /** The call's result, where the function it runs is known. */
  lower(call: ts.CallExpression, builder: IrFunctionBuilder, source: SealedCallSource): IrValueId | undefined;
}

export function sealedCallSites(
  calls: ReadonlyMap<ts.CallExpression, SealedCall>,
  { of, storageOf }: SealedShapes,
  targetOf: (fn: SealedFunction) => IrFuncRef,
  isStrict: (code: ts.FunctionLikeDeclaration) => boolean,
): SealedCallSites {
  const passed = (type: FieldType): SlotStorage => {
    const storage = storageOf(type);
    return storage.kind === "dynamic" ? DYNAMIC : storage;
  };
  // §15.10: strict code gives up its frame for a call it returns. A result that changed its form would need the frame.
  const kept = new Set<SealedCallable>();
  for (const [call, { targets }] of calls) {
    const isTail = isReturnedCall(call) && isStrictAround(call, isStrict);
    for (const { callable } of targets)
      if (isTail || hasTailCall(callable.fn, isStrict(callable.fn))) kept.add(callable);
  }
  const signatures = new Map<ts.Node, SealedSignature>();
  for (const { targets } of calls.values())
    for (const { callable } of targets) {
      const { fn, self, parameters, result } = callable;
      signatures.set(fn, {
        self: self && passed(self),
        parameters: parameters.map(passed),
        result: kept.has(callable) ? DYNAMIC : result && passed(result),
      });
    }
  const isOneOf = (builder: IrFunctionBuilder, value: IrValueId, makers: readonly SealedConstructor[]): IrValueId => {
    const [first, ...others] = makers.map((maker) => () => isInstance(builder, value, of.get(maker)!.shape));
    return others.reduce(
      (found, test) => builder.emitIfElseValue(found, () => found, test, builder.typeOf(found)),
      first!(),
    );
  };
  return {
    signatureOf: (fn) => signatures.get(fn),
    lower(call, builder, source) {
      const known = calls.get(call);
      if (!known) return undefined;
      const receiver = source.receiver();
      if (known.mayBeNullish) {
        const cond = emitNullishTest(builder, receiver);
        builder.emitIfStmt({
          cond,
          then: builder.collectBodyInstrs(() => source.readMethod(receiver)),
          else: [],
        });
      }
      const given = call.arguments.map(source.argument);
      const run = ({ callable }: SealedTarget): IrValueId => {
        const signature = signatures.get(callable.fn)!;
        const args = signature.parameters.map((storage, index) =>
          intoContent(builder, given[index] ?? builder.emitDynUndefined(JS_TAG_IDS.Undefined), storage),
        );
        if (signature.self) args.unshift(intoContent(builder, receiver, signature.self));
        return givenBy(builder, signature, callBody(builder, targetOf(callable.fn), args, signature));
      };
      const [first, ...others] = known.targets;
      if (others.length === 0 && !known.mayLackMethod) return run(first!);
      const result = commonStorage(known.targets.map(({ callable }) => signatures.get(callable.fn)!.result));
      const from = (index: number): IrValueId => {
        const target = known.targets[index];
        if (!target) return intoContent(builder, source.throwNotCallable(), result);
        const own = () => intoContent(builder, run(target), result);
        if (index === others.length && !known.mayLackMethod) return own();
        return builder.emitIfElseValue(
          isOneOf(builder, receiver, target.receivers),
          own,
          () => from(index + 1),
          result.type,
        );
      };
      return fromContent(builder, from(0), result);
    },
  };
}

/** What holds the result of each target: a type of its own where all agree, up to null and undefined. */
function commonStorage(results: readonly (SlotStorage | undefined)[]): SlotStorage {
  const [first, ...others] = results;
  if (!first || first.kind === "dynamic") return DYNAMIC;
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

/** The entry of the function object: `this` and the arguments are dynamic values, and so is the result. */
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

/** Binds the body's inputs as the values its code reads, and makes its returns give the result's type. */
export function enterSealedBody(
  builder: IrFunctionBuilder,
  signature: SealedSignature,
  inputs: readonly IrValueId[],
): { readonly self: IrValueId | undefined; readonly parameters: readonly IrValueId[] } {
  const values = inputsOf(signature).map((storage, index) => fromContent(builder, inputs[index]!, storage));
  const { result } = signature;
  builder.convertReturns((value) => (result && value !== null ? intoContent(builder, value, result) : null));
  return signature.self ? { self: values[0], parameters: values.slice(1) } : { self: undefined, parameters: values };
}
