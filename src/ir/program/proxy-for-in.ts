// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9116) A for-in over an object with a proxy on its prototype chain (§14.7.5.9 EnumerateObjectProperties), in the
 * order V8 has for proxies: first the keys of the whole chain, enumerable or not, then for each key, right before its
 * visit, the first descriptor of that name on the chain. The realm's bodies answer for any other object.
 */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { createDataProperty } from "./dynamic-array-like.js";
import { descriptorFlag } from "./dynamic-descriptor-objects.js";
import { indexLoop } from "./dynamic-index-loop.js";
import {
  objectOperation,
  objectOperationType,
  realmBodyOf,
  sharedObjectOperation,
} from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, I32, booleanConst, numberConst, statementIf } from "./dynamic-value-types.js";
import { forEachKey } from "./own-key-loop.js";
import { prototypeWalk } from "./prototype-chain.js";

/** The prototype of `object`, `parent`, whose kinds it learns, and whether it is `null`. */
function parentOf(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId) {
  const [parent, isNull] = [b.fresh(), b.fresh()];
  b.kinds.learn(parent, [...objectKinds(b.admitted), "null"]);
  const instrs = [
    objectOperation(b, "get-prototype-of", [object], parent),
    ...b.kindTest(instr, "null", parent, isNull, BOOLEAN),
  ];
  return { parent, isNull, instrs };
}

/** `visit` for each key of the realm's key list `keys`. */
function forEachListed(b: ObjectStaticBuilders, keys: IrValueId, visit: (key: IrValueId) => IrInstr[]): IrInstr[] {
  const [length, end, zero] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    realmCall("js.object.key-list-length", [keys], length),
    { kind: "unary", op: "f64.convert_i32_s", rand: length, result: end, resultType: F64 },
    numberConst(0, zero),
    ...indexLoop(b, "inherited key", zero, end, (index) => {
      const [at, key] = [b.fresh(), b.fresh()];
      return [
        { kind: "unary", op: "i32.trunc_sat_f64_s", rand: index, result: at, resultType: I32 },
        realmCall("js.object.key-list-get", [keys, at], key),
        ...visit(key),
      ];
    }),
  ];
}

/** The keys a for-in over `object` may visit, as the realm's key list: its own strings, then its prototype's. */
export const proxyForInKeys =
  (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId): Arm =>
  (result) => {
    const [listed, inherited] = [b.fresh(), b.fresh()];
    const list = (key: IrValueId): IrInstr[] => {
      const repeated = b.fresh();
      return [
        realmCall("js.object.has", [listed, key], repeated),
        statementIf(
          repeated,
          [],
          [...createDataProperty(b, listed, key, key), realmCall("js.object.key-list-push", [result, key])],
        ),
      ];
    };
    const listString = (key: IrValueId): IrInstr[] => {
      const isString = b.holds(instr, key, ["string"]);
      return [...isString.instrs, statementIf(isString.cond, list(key), [])];
    };
    const { parent, isNull, instrs } = parentOf(b, instr, object);
    return [
      realmCall("js.object.key-list-create", [], result),
      realmCall("js.object.create-null", [], listed),
      ...forEachKey(b, instr, "own key", (r) => [objectOperation(b, "own-keys", [object], r)], listString),
      ...instrs,
      statementIf(
        isNull,
        [],
        [sharedObjectOperation("for-in-keys", [parent], inherited), ...forEachListed(b, inherited, list)],
      ),
    ];
  };

/** Whether a for-in over `object` visits `key`: the first property of that name on the chain is enumerable. */
export const proxyForInVisits =
  (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, key: IrValueId): Arm =>
  (result) => {
    const descriptor = b.fresh();
    const absent = b.holds(instr, descriptor, ["undefined"]);
    const inherited: Arm = (r) => {
      const { parent, isNull, instrs } = parentOf(b, instr, object);
      const above: Arm = (s) => [sharedObjectOperation("for-in-visits", [parent, key], s)];
      return [...instrs, b.branch(isNull, (s) => [booleanConst(false, s)], above, r, BOOLEAN)];
    };
    return [
      objectOperation(b, "own-descriptor", [object, key], descriptor),
      ...absent.instrs,
      b.branch(absent.cond, inherited, (r) => descriptorFlag(b, instr, descriptor, "enumerable", r), result, BOOLEAN),
    ];
  };

/** `proxied` where a proxy is above `object`, which is none itself, else the realm's body of `operation`. */
const unlessBelowProxy =
  <Operands extends readonly IrValueId[]>(
    operation: "for-in-keys" | "for-in-visits",
    proxied: (b: ObjectStaticBuilders, instr: IrInstr, ...operands: Operands) => Arm,
  ) =>
  (b: ObjectStaticBuilders, instr: IrInstr, ...operands: Operands): Arm => {
    const isProxy = b.fresh();
    const { instrs, end } = prototypeWalk(
      b,
      instr,
      operands[0]!,
      objectKinds(b.admitted).filter((kind) => kind !== "proxy"),
    );
    return (r) => [
      ...instrs,
      ...b.kindTest(instr, "proxy", end, isProxy, BOOLEAN),
      b.branch(
        isProxy,
        proxied(b, instr, ...operands),
        (s) => [realmCall(realmBodyOf(operation), operands, s)],
        r,
        objectOperationType(operation),
      ),
    ];
  };

export const ordinaryForInKeys = unlessBelowProxy("for-in-keys", proxyForInKeys);
const visitAlongChain = unlessBelowProxy("for-in-visits", proxyForInVisits);

/** (#10539) An enumerable own property answers both visit rules, even with a proxy in the prototype chain.
 * Test the live descriptor without calling its getter or speculating about the body. */
export function ordinaryForInVisits(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, key: IrValueId): Arm {
  const otherwise = visitAlongChain(b, instr, object, key);
  if (forcesMiss()) return otherwise;
  const enumerable = b.fresh();
  return (r) => [
    ...b.selectorCall("js.object.has-own", [object, key], 1, enumerable),
    b.branch(enumerable, (s) => [booleanConst(true, s)], otherwise, r, BOOLEAN),
  ];
}
