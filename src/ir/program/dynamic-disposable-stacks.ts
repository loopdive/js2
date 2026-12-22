// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) DisposableStack in the dynamic-value legalization. A stack is a realm object branded
 * `REALM_BRAND.disposableStack` that holds whether it is disposed and its resources (`realm-disposable-bodies.ts`),
 * which `dynamic-dispose.ts` makes and disposes: `use` adds a value's own `@@dispose`, `defer` a function without
 * arguments, `adopt` one with the value as its argument.
 */
import type { DisposableStackMethod } from "../../shared/contracts/disposable-stacks.js";
import { DISPOSABLE_STACK } from "../../shared/contracts/disposable-stacks.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { addDisposableResource, disposeResources, noResources, resource } from "./dynamic-dispose.js";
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

/** The resource whose disposal calls `method` on `self` with `args`, on top of `stack`'s. */
function addTo(
  b: ObjectStaticBuilders,
  stack: IrValueId,
  method: IrValueId,
  self: IrValueId,
  args: readonly IrValueId[] = [],
): IrInstr[] {
  const [previous, resources] = [b.fresh(), b.fresh()];
  return [
    realmCall("js.object.disposable-stack-resources", [stack], previous),
    ...resource(b, previous, method, self, args, resources),
    realmCall("js.object.disposable-stack-push", [stack, resources]),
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

/** `then` on a pending stack; a disposed one is the ReferenceError every method but `dispose` throws. */
const whilePending = (b: ObjectStaticBuilders, { instr, receiver }: BuiltinCall, then: Arm): Arm =>
  byState(b, receiver, (r) => referenceErrorAnswer(b, instr, "DisposableStack is already disposed", r), then);

/** `use(value)`: AddDisposableResource; the answer is `value`. */
const use: Algorithm = (b, call, result) => {
  const { instr, receiver, args } = call;
  const { value, instrs } = operand(b, instr, args[0]);
  const pending: Arm = (r) => [
    ...addDisposableResource(b, instr, value, (method) => addTo(b, receiver, method, value)),
    carried(value, r),
  ];
  return [...instrs, ...whilePending(b, call, pending)(result)];
};

/** `defer(onDispose)` and `adopt(value, onDispose)`: a callable whose `this` is `undefined`, with `adopt`'s value. */
const deferred =
  (adopts: boolean): Algorithm =>
  (b, call, result) => {
    const { instr, receiver, args } = call;
    const absent = operand(b, instr, undefined);
    const adopted = adopts ? [operand(b, instr, args[0])] : [];
    const onDispose = operand(b, instr, args[adopted.length]);
    const callable = b.holds(instr, onDispose.value, ["function"]);
    const values = adopted.map(({ value }) => value);
    const add: Arm = (r) => [
      ...absent.instrs,
      ...addTo(b, receiver, onDispose.value, absent.value, values),
      carried(values[0] ?? absent.value, r),
    ];
    const invalid: Arm = (r) => typeErrorAnswer(b, instr, "The dispose callback is not a function", r);
    const pending: Arm = (r) => [...callable.instrs, b.branch(callable.cond, add, invalid, r, CARRIER)];
    return [...adopted.flatMap(({ instrs }) => instrs), ...onDispose.instrs, ...whilePending(b, call, pending)(result)];
  };

const take = (stack: IrValueId, resources: IrValueId): IrInstr =>
  realmCall("js.object.disposable-stack-take", [stack], resources);

/** `dispose()`: a disposed stack stays as it is; a pending one is disposed before its first resource is. */
const dispose: Algorithm = (b, { instr, receiver }, result) => {
  const done: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  const all: Arm = (r) => {
    const resources = b.fresh();
    return [take(receiver, resources), ...disposeResources(b, resources), ...done(r)];
  };
  return byState(b, receiver, done, all)(result);
};

/** `move()`: a new pending stack with the resources, which leaves this one disposed. */
const move: Algorithm = (b, call, result) =>
  whilePending(b, call, (r) => {
    const resources = b.fresh();
    return [take(call.receiver, resources), realmCall("js.object.create-disposable-stack", [resources], r)];
  })(result);

const ALGORITHMS: Readonly<Record<DisposableStackMethod, Algorithm>> = {
  adopt: deferred(true),
  defer: deferred(false),
  dispose,
  move,
  use,
};

/** DisposableStack.prototype's `name` called on `call`'s receiver, which must be a stack. */
export const disposableStackMethod = (
  b: ObjectStaticBuilders,
  name: DisposableStackMethod,
  call: BuiltinCall,
  result: IrValueId,
): IrInstr[] =>
  requireReceiverBrand(
    b,
    call,
    REALM_BRAND.disposableStack,
    DISPOSABLE_STACK,
    name,
    (r) => ALGORITHMS[name](b, call, r),
    result,
  );

/** `new DisposableStack()`, a pending stack without resources; a call without `new` is a TypeError. */
export function dynamicDisposableStackConstruction(b: ObjectStaticBuilders, instr: RealmConstruction): IrInstr[] {
  const withoutNew = requiresNew(b, instr, DISPOSABLE_STACK, instr.result!);
  if (withoutNew) return withoutNew;
  const resources = b.fresh();
  return [noResources(resources), realmCall("js.object.create-disposable-stack", [resources], instr.result!)];
}
