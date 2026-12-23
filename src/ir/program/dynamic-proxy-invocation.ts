// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { argumentArray } from "./dynamic-array-like.js";
import {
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
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { namedKey, callWithList, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { internalMethod, proxyGet, unlessRevoked } from "./dynamic-proxy.js";

/** What decides `value`'s capabilities: a proxy's innermost target ({@link proxyBase}), any other value itself. */
export const throughProxies = (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId) =>
  b.kinds.kindsOf(value).includes("proxy") ? proxyBase(b, instr, value) : { base: value, instrs: [] };

/** The [[ProxyTarget]] of `proxy`. */
const targetOf =
  (proxy: IrValueId): Arm =>
  (r) => [realmCall("js.object.proxy-target", [proxy], r)];

/**
 * Peel proxy layers without observing handlers, each by `peel`. Both internal capabilities are inherited from the
 * ultimate target.
 */
export function proxyBase(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, peel = targetOf) {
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
    body: [...peel(object)(target), writeSlot(slot, target)],
    result: null,
    resultType: null,
  };
  return { base, instrs: [writeSlot(slot, proxy), walk, readSlot(slot, base, CARRIER)] };
}

/** (#8254) The last target of `proxy` for `operation`, which throws where a proxy on the way is revoked. */
export const liveProxyBase = (b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, operation: string) =>
  proxyBase(b, instr, proxy, (layer) => unlessRevoked(b, instr, layer, operation, () => targetOf(layer), CARRIER));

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
  // §10.1.14 GetPrototypeFromConstructor. The realm of the default prototype is the last target's (GetFunctionRealm).
  const throughGet =
    (proxy: IrValueId): Arm =>
    (r) => {
      const [name, prototype] = [namedKey(b, "prototype"), b.fresh()];
      const primitive: Arm = (s) => [...liveProxyBase(b, instr, proxy, "construct").instrs, carried(prototype, s)];
      return [
        ...name.instrs,
        ...proxyGet(b, instr, proxy, name.key, proxy)(prototype),
        ...b.answeringProxies.splitKinds(
          instr,
          prototype,
          (kind) => IS_OBJECT[kind],
          (s) => [carried(prototype, s)],
          () => primitive,
          r,
          CARRIER,
        ),
      ];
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
 */
export function proxyConstruct(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  withList: (then: (list: IrValueId) => Arm) => Arm,
  newTarget: IrValueId = proxy,
): Arm {
  const notConstructor: Arm = (r) => typeErrorAnswer(b, instr, "Value is not a constructor", r);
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
