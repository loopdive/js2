// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { argumentArray } from "./dynamic-array-like.js";
import {
  constructOr,
  whereConstructor,
  whereSourceClosure,
  ordinaryConstruct,
  getPrototype,
} from "./dynamic-function-operations.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Arm } from "./dynamic-value-chains.js";
import { numberConst, BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { byProxy, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { IS_OBJECT, sharesConverting } from "./dynamic-value-kinds.js";
import { CONSTRUCT_HELPER, sharedConversionCall } from "./to-primitive-variants.js";
import { namedKey, callWithList, realmCall, typeErrorAnswer, vectorOf } from "./dynamic-realm-calls.js";
import { internalMethod, proxyGet } from "./dynamic-proxy.js";

/** What decides `value`'s capabilities: a proxy's innermost target ({@link proxyBase}), any other value itself. */
export const throughProxies = (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId) =>
  mayBeProxy(b, value) ? proxyBase(b, instr, value) : { base: value, instrs: [] };

/** Whether `value` may be a Proxy. */
export const mayBeProxy = (b: ObjectStaticBuilders, value: IrValueId): boolean =>
  b.kinds.kindsOf(value).includes("proxy");

/** Peel proxy layers without observing handlers. Both internal capabilities are inherited from the ultimate target. */
export function proxyBase(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId) {
  const slot = b.slot("proxy base", VALUE);
  const object = b.fresh(),
    target = b.fresh(),
    is = b.fresh(),
    base = b.fresh();
  b.kinds.learn(
    base,
    b.admitted.filter((kind) => kind !== "proxy"),
  );
  const walk: IrInstr = {
    kind: "while.loop",
    cond: [readSlot(slot, object, CARRIER), ...b.kindTest(instr, "proxy", object, is, BOOLEAN)],
    condValue: is,
    body: [realmCall("js.object.proxy-target", [object], target), writeSlot(slot, target)],
    result: null,
    resultType: null,
  };
  return { base, instrs: [writeSlot(slot, proxy), walk, readSlot(slot, base, CARRIER)] };
}

/**
 * §10.5.12 [[Call]] of `proxy` with `self` and the arguments of the caller vector `vector`: the `apply` trap's answer
 * over a fresh array of them; without a trap, Call of the target with the vector itself.
 */
export function proxyCall(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  self: IrValueId,
  vector: IrValueId,
): Arm {
  const list = b.fresh();
  const callable = b.callable(instr, proxy);
  const invoke = internalMethod(b, instr, proxy, {
    trap: "apply",
    resultType: CARRIER,
    prepare: argumentArray(b, vector, undefined, list),
    operands: [self, list],
    called: (_target, answer, r) => [carried(answer, r)],
    forward: (target) => callWithList(target, self)(vector),
  });
  const notCallable: Arm = (r) => typeErrorAnswer(b, instr, "Value is not callable", r);
  return (r) => [...callable.instrs, b.branch(callable.cond, invoke, notCallable, r, CARRIER)];
}

/** [[Construct]] of the proxy's `target` with the proxy's `newTarget` (§10.5.13 step 7). */
function forwardedConstruct(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  vector: IrValueId,
  newTarget: IrValueId,
): Arm {
  // The existing invocation record can publish only the actual callee.
  if (b.program.observesNewTarget) return (r) => b.abort(instr, "new.target in a forwarded proxy constructor", r);
  const f = b.functionOperations;
  const throughGet =
    (proxy: IrValueId): Arm =>
    (r) => {
      const name = namedKey(b, "prototype");
      return [...name.instrs, ...proxyGet(b, instr, proxy, name.key, proxy)(r)];
    };
  const readPrototype = byProxy(b, instr, newTarget, throughGet, (fn) => (r) => getPrototype(f, fn, r), CARRIER);
  const invoke = (fn: IrValueId, object: IrValueId, answer: IrValueId) => callWithList(fn, object)(vector)(answer);
  return whereSourceClosure(f, target, ordinaryConstruct(f, instr, target, invoke, newTarget, readPrototype), (r) =>
    b.abort(instr, "a forwarded proxy with a built-in constructor", r),
  );
}

/** IsConstructor of `value`, a Proxy or a function: `then` where its innermost target is one (§10.5.14 step 7), no trap run. */
export const whereBaseConstructs =
  (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    const { base, instrs } = proxyBase(b, instr, value);
    return [...instrs, ...whereConstructor(b.functionOperations, instr, base, then, otherwise)(r)];
  };

/**
 * §10.5.13 [[Construct]] of `proxy` with `newTarget` and the arguments `withList` reads once both are known to be
 * constructors: the `construct` trap's answer, which must be an object; without a trap, [[Construct]] of the target.
 * Where one of them is no constructor, `notConstructor` answers.
 */
export function proxyConstruct(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  withList: (then: (list: IrValueId) => Arm) => Arm,
  newTarget: IrValueId = proxy,
  notConstructor: Arm = (r) => typeErrorAnswer(b, instr, "Value is not a constructor", r),
): Arm {
  const construct = (vector: IrValueId): Arm => {
    const list = b.fresh();
    return internalMethod(b, instr, proxy, {
      trap: "construct",
      resultType: CARRIER,
      prepare: argumentArray(b, vector, undefined, list),
      operands: [list, newTarget],
      called: (_target, answer, r) =>
        b.answeringProxies.splitKinds(
          instr,
          answer,
          (kind) => IS_OBJECT[kind],
          (s) => [carried(answer, s)],
          () => (s) => typeErrorAnswer(b, instr, "Proxy construct trap must return an object", s),
          r,
          CARRIER,
        ),
      forward: (target) => forwardedConstruct(b, instr, target, vector, newTarget),
    });
  };
  const collected = withList(construct);
  const whereBoth =
    newTarget === proxy ? collected : whereBaseConstructs(b, instr, newTarget, collected, notConstructor);
  return whereBaseConstructs(b, instr, proxy, whereBoth, notConstructor);
}

/**
 * (#8039) Construct(`callee`, `args`), a proxy's by {@link proxyConstruct}: `construct` answers a callee that is no
 * proxy, `notConstructor` a proxy of no constructor.
 */
export function constructThroughProxies(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  construct: (callee: IrValueId) => Arm,
  notConstructor?: Arm,
): Arm {
  if (!mayBeProxy(b, callee)) return construct(callee);
  const withList = (then: (list: IrValueId) => Arm): Arm => {
    // The trap's array reads its length, so a call without arguments has a vector too.
    const [list, absent] = [b.fresh(), b.fresh()];
    return (r) => [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...vectorOf(b, [...args, absent], list, args.length),
      ...then(list)(r),
    ];
  };
  const proxied = (proxy: IrValueId) => proxyConstruct(b, instr, proxy, withList, undefined, notConstructor);
  return byProxy(b, instr, callee, proxied, construct, CARRIER);
}

/**
 * (#8684) Construct(`callee`, `args`) where IsConstructor(`callee`), else `otherwise`; the callee may be a proxy, which
 * the program's shared construction (`CONSTRUCT_HELPER`) constructs where it has one.
 */
export const constructAnyOr = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  otherwise: Arm,
): Arm => {
  const construct = (ordinary: IrValueId) => constructOr(b.functionOperations, instr, ordinary, args, otherwise);
  if (!mayBeProxy(b, callee) || !sharesConverting(b.program))
    return constructThroughProxies(b, instr, callee, args, construct, otherwise);
  const shared = (proxy: IrValueId): Arm => {
    const call: Arm = (r) => [
      sharedConversionCall(instr, CONSTRUCT_HELPER + args.length, [proxy, ...args], r, CARRIER),
    ];
    return whereBaseConstructs(b, instr, proxy, call, otherwise);
  };
  return byProxy(b, instr, callee, shared, construct, CARRIER);
};
