// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) DisposableStack and (#8898) AsyncDisposableStack in the dynamic-value legalization. A stack is a realm object
 * with a brand of its own (`REALM_BRAND`) that holds whether it is disposed and its capability
 * (`realm-disposable-bodies.ts`), whose resources `dynamic-dispose.ts` makes:
 * `use` adds a value's own `@@dispose` or `@@asyncDispose`, `defer` a function without arguments, `adopt` one with the
 * value as its argument.
 */
import {
  DISPOSABLE_STACKS,
  type DisposableStackFamily,
  type DisposableStackMethod,
} from "../../shared/contracts/disposable-stacks.js";
import { IR_DYN_DISPOSE_ASYNC } from "../../shared/contracts/dynamic-disposal-helper.js";
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { orRejected, startCoroutine } from "./dynamic-async-functions.js";
import {
  addAsyncDisposableResource,
  addDisposableResource,
  asyncCallResource,
  callResource,
  disposeResources,
  noResources,
  type AddResource,
  type CallResource,
  type ResourceOn,
} from "./dynamic-dispose.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  operand,
  realmCall,
  referenceErrorAnswer,
  requiresNew,
  typeErrorAnswer,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];

const capabilityOf = (stack: IrValueId, capability: IrValueId): IrInstr =>
  realmCall("js.object.disposable-stack-capability", [stack], capability);

/** The resource `on` those of `capability`. */
function addTo(b: ObjectStaticBuilders, capability: IrValueId, on: ResourceOn): IrInstr[] {
  const [previous, resources] = [b.fresh(), b.fresh()];
  return [
    realmCall("js.object.dispose-capability-resources", [capability], previous),
    ...on(previous, resources),
    realmCall("js.object.dispose-capability-push", [capability, resources]),
  ];
}

/** `disposed` where `stack` is, else `pending`. */
function byState(b: ObjectStaticBuilders, stack: IrValueId, disposed: Arm, pending: Arm): Arm {
  return (r) => {
    const state = b.fresh();
    return [
      realmCall("js.object.disposable-stack-disposed", [stack], state),
      b.branch(state, disposed, pending, r, CARRIER),
    ];
  };
}

/** `then` on a pending stack `name`; a disposed one is the ReferenceError every method but the disposer throws. */
const whilePending = (b: ObjectStaticBuilders, name: string, { instr, receiver }: BuiltinCall, then: Arm): Arm =>
  byState(b, receiver, (r) => referenceErrorAnswer(b, instr, `${name} is already disposed`, r), then);

/**
 * `use(value)`: `addResource` of `value`, which is the answer. It takes the capability before it reads the method, so a
 * getter that moves the stack leaves the resource with the new one.
 */
const use =
  (name: string, addResource: AddResource): Algorithm =>
  (b, call, result) => {
    const { instr, receiver, args } = call;
    const { value, instrs } = operand(b, instr, args[0]);
    const capability = b.fresh();
    const pending: Arm = (r) => [
      capabilityOf(receiver, capability),
      ...addResource(b, instr, value, (on) => addTo(b, capability, on)),
      carried(value, r),
    ];
    return [...instrs, ...whilePending(b, name, call, pending)(result)];
  };

/**
 * `defer(onDispose)` and `adopt(value, onDispose)`: the resource that `callOf` a callable whose `this` is `undefined`,
 * with `adopt`'s value.
 */
const deferred =
  (name: string, callOf: CallResource, adopts: boolean): Algorithm =>
  (b, call, result) => {
    const { instr, receiver, args } = call;
    const absent = operand(b, instr, undefined);
    const adopted = adopts ? [operand(b, instr, args[0])] : [];
    const onDispose = operand(b, instr, args[adopted.length]);
    const callable = b.callable(instr, onDispose.value);
    const values = adopted.map(({ value }) => value);
    const capability = b.fresh();
    const add: Arm = (r) => [
      ...absent.instrs,
      capabilityOf(receiver, capability),
      ...addTo(b, capability, callOf(b, onDispose.value, absent.value, values)),
      carried(values[0] ?? absent.value, r),
    ];
    const invalid: Arm = (r) => typeErrorAnswer(b, instr, "The dispose callback is not a function", r);
    const pending: Arm = (r) => [...callable.instrs, b.branch(callable.cond, add, invalid, r, CARRIER)];
    return [
      ...adopted.flatMap(({ instrs }) => instrs),
      ...onDispose.instrs,
      ...whilePending(b, name, call, pending)(result),
    ];
  };

/** The capability of `stack`, which becomes disposed. */
const take = (stack: IrValueId, capability: IrValueId): IrInstr =>
  realmCall("js.object.disposable-stack-take", [stack], capability);

/** The resources of the pending `stack`, which becomes disposed before the first of them is. */
function takeResources(b: ObjectStaticBuilders, stack: IrValueId, resources: IrValueId): IrInstr[] {
  const capability = b.fresh();
  return [take(stack, capability), realmCall("js.object.dispose-capability-resources", [capability], resources)];
}

/** `dispose()`: a disposed stack stays as it is. */
const dispose: Algorithm = (b, { instr, receiver }, result) => {
  const done: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  const all: Arm = (r) => {
    const resources = b.fresh();
    return [...takeResources(b, receiver, resources), ...disposeResources(b, resources), ...done(r)];
  };
  return byState(b, receiver, done, all)(result);
};

/** `disposeAsync()`: the promise of the coroutine that disposes the resources, none of a disposed stack. */
const disposeAsync: Algorithm = (b, { instr, receiver }, result) => {
  const [resources, coroutine] = [b.fresh(), b.fresh()];
  return [
    ...byState(
      b,
      receiver,
      (r) => [noResources(r)],
      (r) => takeResources(b, receiver, r),
    )(resources),
    {
      kind: "call",
      target: irRuntimeFuncRef(IR_DYN_DISPOSE_ASYNC),
      args: [resources],
      result: coroutine,
      resultType: CARRIER,
    },
    ...startCoroutine(b, instr, coroutine, result),
  ];
};

/** The contract that creates each stack. */
const CREATE = {
  disposableStack: "js.object.create-disposable-stack",
  asyncDisposableStack: "js.object.create-async-disposable-stack",
} as const satisfies Record<DisposableStackFamily, string>;

/** `move()`: a new pending stack with the capability, which leaves this one disposed. */
const move =
  (family: DisposableStackFamily): Algorithm =>
  (b, call, result) =>
    whilePending(b, DISPOSABLE_STACKS[family].name, call, (r) => {
      const capability = b.fresh();
      return [take(call.receiver, capability), realmCall(CREATE[family], [capability], r)];
    })(result);

/** The methods that differ between the stacks only in the resources they make. */
const adding = (family: DisposableStackFamily, addResource: AddResource, callOf: CallResource) => {
  const { name } = DISPOSABLE_STACKS[family];
  return {
    adopt: deferred(name, callOf, true),
    defer: deferred(name, callOf, false),
    move: move(family),
    use: use(name, addResource),
  };
};

const ALGORITHMS: Readonly<Record<DisposableStackFamily, Partial<Record<DisposableStackMethod, Algorithm>>>> = {
  disposableStack: { ...adding("disposableStack", addDisposableResource, callResource), dispose },
  asyncDisposableStack: {
    ...adding("asyncDisposableStack", addAsyncDisposableResource, asyncCallResource),
    disposeAsync,
  },
};

/**
 * The method `name` of the prototype of `family`'s stacks called on `call`'s receiver, which must be one; an
 * incompatible receiver of `disposeAsync` rejects its promise (§27.5.3.3 step 3).
 */
export function disposableStackMethod(
  b: ObjectStaticBuilders,
  family: DisposableStackFamily,
  name: DisposableStackMethod,
  call: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  const algorithm: Arm = (r) => ALGORITHMS[family][name]!(b, call, r);
  const answer: Arm = (r) =>
    requireReceiverBrand(b, call, REALM_BRAND[family], DISPOSABLE_STACKS[family].name, name, algorithm, r);
  return name === "disposeAsync" ? orRejected(b, call.instr, answer)(result) : answer(result);
}

/** `new` of `family`'s constructor, a pending stack without resources; a call without `new` is a TypeError. */
export function dynamicDisposableStackConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  family: DisposableStackFamily,
): IrInstr[] {
  const withoutNew = requiresNew(b, instr, DISPOSABLE_STACKS[family].name, instr.result!);
  if (withoutNew) return withoutNew;
  const none = b.fresh();
  return [noResources(none), realmCall(CREATE[family], [none], instr.result!)];
}
