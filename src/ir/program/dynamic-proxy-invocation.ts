// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { callWithList, withArgumentList } from "./dynamic-function-methods.js";
import { indexKey } from "./dynamic-array-like.js";
import { arrayOfValues } from "./dynamic-array-constructors.js";
import {
  whereConstructor,
  whereFunction,
  whereSourceClosure,
  ordinaryConstruct,
  getPrototype,
} from "./dynamic-function-operations.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Arm } from "./dynamic-value-chains.js";
import { statementIf, numberConst, BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import { forEachArgument, VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { byProxy, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { argumentCount, namedKey, callbackCall, realmCall, typeError, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { internalMethod, proxyGet } from "./dynamic-proxy.js";

/** ValidateNonRevokedProxy without reading a user-visible property. */
export function validateProxy(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId): IrInstr[] {
  const handler = b.fresh(),
    revoked = b.fresh();
  return [
    realmCall("js.object.proxy-handler", [object], handler),
    ...b.kindTest(instr, "undefined", handler, revoked, BOOLEAN),
    statementIf(revoked, typeError({ ...b, carrier: CARRIER }, "Cannot perform operation on a revoked proxy")),
  ];
}

/** Capabilities survive revocation. IsArray instead validates every layer without invoking traps. */
export function proxyBase(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  mode: "capability" | "validate" = "capability",
) {
  const slot = b.slot("proxy base", VALUE);
  const object = b.fresh(),
    target = b.fresh(),
    is = b.fresh(),
    base = b.fresh();
  b.kinds.learn(
    base,
    b.admitted.filter((kind) => kind !== "proxy"),
  );
  const validate = mode === "validate" ? validateProxy(b, instr, object) : [];
  const walk: IrInstr = {
    kind: "while.loop",
    cond: [readSlot(slot, object, CARRIER), ...b.kindTest(instr, "proxy", object, is, BOOLEAN)],
    condValue: is,
    body: [...validate, realmCall("js.object.proxy-target", [object], target), writeSlot(slot, target)],
    result: null,
    resultType: null,
  };
  return { base, instrs: [writeSlot(slot, proxy), walk, readSlot(slot, base, CARRIER)] };
}

function argumentArray(b: ObjectStaticBuilders, vector: IrValueId, result: IrValueId): IrInstr[] {
  const count = b.fresh(),
    zero = b.fresh(),
    descriptor = b.fresh();
  return [
    argumentCount(vector, count),
    numberConst(0, zero),
    numberConst(FULL_DATA_DESCRIPTOR, descriptor),
    realmCall("js.object.create-array", [count], result),
    ...forEachArgument(b, "proxy arguments", vector, zero, count, (value, index) => {
      const key = b.fresh();
      return [...indexKey(b, index, key), realmCall("js.object.define-data", [result, key, value, descriptor])];
    }),
  ];
}

/** §10.5.12–13. Check the target capabilities before collecting a Reflect list
 * or consulting a handler. Only an actual trap receives a fresh arguments array.
 * An absent trap forwards with the original receiver or newTarget. */
export function proxyInvoke(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  args: readonly IrValueId[],
  self?: IrValueId,
  reflect?: { arrayLike: IrValueId; newTarget?: IrValueId },
): Arm {
  const { base, instrs } = proxyBase(b, instr, proxy);
  const construct = self === undefined;
  const newTarget = reflect?.newTarget ?? proxy;
  const invalid: Arm = (r) =>
    typeErrorAnswer(b, instr, construct ? "Value is not a constructor" : "Value is not callable", r);
  const forward = (target: IrValueId, vector?: IrValueId): Arm => {
    const call = (fn: IrValueId, receiver: IrValueId, result: IrValueId) =>
      vector === undefined
        ? callbackCall(b, instr, "forwarded proxy", fn, receiver, args, result)
        : callWithList(fn, receiver)(vector)(result);
    if (!construct) return (r) => call(target, self, r);
    // The existing invocation record can publish only the actual callee.
    if (b.program.observesNewTarget) return (r) => b.abort(instr, "new.target in a forwarded proxy constructor", r);
    const read = (result: IrValueId) =>
      byProxy(
        b,
        instr,
        newTarget,
        (p) => (r) => {
          const name = namedKey(b, "prototype");
          return [...name.instrs, ...proxyGet(b, instr, p, name.key, p, r)];
        },
        (fn) => (r) => getPrototype(b.functionOperations, fn, r),
        CARRIER,
      )(result);
    return whereSourceClosure(
      b.functionOperations,
      target,
      ordinaryConstruct(b.functionOperations, instr, target, call, newTarget, read),
      (r) => b.abort(instr, "a forwarded proxy with a built-in constructor", r),
    );
  };
  const invoke = (vector?: IrValueId): Arm => {
    const list = b.fresh();
    return internalMethod(b, instr, proxy, {
      trap: construct ? "construct" : "apply",
      resultType: CARRIER,
      prepare: vector === undefined ? arrayOfValues(b, args, list) : argumentArray(b, vector, list),
      operands: construct ? [list, newTarget] : [self, list],
      called: (_target, answer, r) =>
        construct
          ? b.answeringProxies.splitKinds(
              instr,
              answer,
              (kind) => IS_OBJECT[kind],
              (s) => [carried(answer, s)],
              () => (s) => typeErrorAnswer(b, instr, "Proxy construct trap must return an object", s),
              r,
              CARRIER,
            )
          : [carried(answer, r)],
      forward: (target) => forward(target, vector),
    });
  };
  const collected = reflect ? withArgumentList(b, instr, reflect.arrayLike, false, invoke) : invoke();
  const checked: Arm =
    reflect?.newTarget === undefined
      ? collected
      : (r) => {
          const other = proxyBase(b, instr, newTarget);
          return [...other.instrs, ...whereConstructor(b.functionOperations, instr, other.base, collected, invalid)(r)];
        };
  const check = construct ? whereConstructor : whereFunction;
  return (r) => [...instrs, ...check(b.functionOperations, instr, base, checked, invalid)(r)];
}
