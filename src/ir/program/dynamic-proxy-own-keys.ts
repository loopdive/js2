// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8676) §10.5.11 [[OwnPropertyKeys]] of a proxy: the `ownKeys` trap's answer as a list of property keys, checked
 * against the target's own keys. What the built-ins make of the list: `proxy-key-lists.ts`.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { emptyArray, lengthOfArrayLike } from "./dynamic-array-like.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { InternalMethod } from "./dynamic-proxy.js";
import { objectOperation } from "./dynamic-object-operations.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { forEachKey } from "./own-key-loop.js";
import { ownKeyList, unlessStringObject } from "./own-property-guards.js";
import { descriptorFlag } from "./dynamic-descriptor-objects.js";
import { invariant } from "./proxy-target-checks.js";

const TRAP = "ownKeys";
const PROPERTY_KEYS: readonly CarrierKind[] = ["string", "symbol"];

/** Step 8, CreateListFromArrayLike(`answer`, property key), as a realm array; a TypeError for any other element. */
function answeredKeys(b: ObjectStaticBuilders, instr: IrInstr, answer: IrValueId): Arm {
  const collect: Arm = (r) => {
    const [length, zero] = [b.fresh(), b.fresh()];
    return [
      ...emptyArray(b, r),
      ...lengthOfArrayLike(b, instr, answer, length).instrs,
      numberConst(0, zero),
      ...indexLoop(b, "answered key", zero, length, (index) => {
        const [key, isKey] = [b.fresh(), b.fresh()];
        return [
          ...getIndex(b, answer, index, key),
          ...b.anyKind(instr, PROPERTY_KEYS, key, isKey),
          statementIf(
            isKey,
            [createIndex(r, index, key)],
            typeErrorAnswer(b, instr, `'${TRAP}' on proxy: an element is not a valid property name`, b.fresh()),
          ),
        ];
      }),
    ];
  };
  return (r) =>
    b.splitKinds(
      instr,
      answer,
      (kind) => IS_OBJECT[kind],
      unlessStringObject(b, instr, b.program, answer, undefined, collect),
      () => (s) => typeErrorAnswer(b, instr, `'${TRAP}' on proxy: trap result is no object`, s),
      r,
      CARRIER,
    );
}

/**
 * Steps 9-23 for the keys `answered` and the trap's `target`, which may be a proxy: no key twice; then every own key of
 * the target that is not configurable among them; and where the target is not extensible, its own keys and no others.
 */
function checkAgainstTarget(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  answered: IrValueId,
): IrInstr[] {
  const [word, extensible, targetKeys] = [b.fresh(), b.fresh(), b.fresh()];
  // Sets of keys: the answered ones, the target's own and those of them the answer must hold.
  const [seen, owned, required] = [b.fresh(), b.fresh(), b.fresh()];
  const add = (set: IrValueId, key: IrValueId) => realmCall("js.object.define-data", [set, key, key, word]);
  const lacks =
    (set: IrValueId, key: IrValueId): Arm =>
    (r) => {
      const held = b.fresh();
      return [
        realmCall("js.object.has", [set, key], held),
        { kind: "unary", op: "i32.eqz", rand: held, result: r, resultType: BOOLEAN },
      ];
    };
  const fails: Arm = (r) => [booleanConst(false, r)];
  const answeredOnce = (key: IrValueId): IrInstr[] => {
    const twice = b.fresh();
    return [realmCall("js.object.has", [seen, key], twice), invariant(b, instr, TRAP, twice), add(seen, key)];
  };
  // Every descriptor is read before an answered key is missed.
  const describeKey = (key: IrValueId): IrInstr[] => {
    const [descriptor, absent, configurable, free] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    const holds: Arm = (r) => [booleanConst(true, r)];
    return [
      objectOperation(b, "own-descriptor", [target, key], descriptor),
      ...b.kindTest(instr, "undefined", descriptor, absent),
      b.branch(absent, holds, (r) => descriptorFlag(b, instr, descriptor, "configurable", r), configurable, BOOLEAN),
      { kind: "binary", op: "i32.and", lhs: configurable, rhs: extensible, result: free, resultType: BOOLEAN },
      add(owned, key),
      statementIf(free, [], [add(required, key)]),
    ];
  };
  const requiredKey = (key: IrValueId): IrInstr[] => {
    const [needed, missing] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.has", [required, key], needed),
      b.branch(needed, lacks(seen, key), fails, missing, BOOLEAN),
      invariant(b, instr, TRAP, missing),
    ];
  };
  const ownedKey = (key: IrValueId): IrInstr[] => {
    const extra = b.fresh();
    return [...lacks(owned, key)(extra), invariant(b, instr, TRAP, extra)];
  };
  const keysOf =
    (list: IrValueId): Arm =>
    (r) => [carried(list, r)];
  return [
    ...[seen, owned, required].map((set) => realmCall("js.object.create-null", [], set)),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    ...forEachKey(b, instr, "trap key", keysOf(answered), answeredOnce),
    objectOperation(b, "is-extensible", [target], extensible),
    objectOperation(b, "own-keys", [target], targetKeys),
    ...forEachKey(b, instr, "target key", keysOf(targetKeys), describeKey),
    ...forEachKey(b, instr, "required key", keysOf(targetKeys), requiredKey),
    statementIf(extensible, [], forEachKey(b, instr, "owned key", keysOf(answered), ownedKey)),
  ];
}

/** §10.5.11 [[OwnPropertyKeys]]: a new realm array of the trap's keys, or the target's own list without a trap. */
export function ownKeys(b: ObjectStaticBuilders, instr: IrInstr): InternalMethod {
  return {
    trap: TRAP,
    resultType: CARRIER,
    operands: [],
    called: (target, answer, result) => [
      ...answeredKeys(b, instr, answer)(result),
      ...checkAgainstTarget(b, instr, target, result),
    ],
    forward: (target) => ownKeyList(b, instr, b.program, target, "js.object.own-keys"),
  };
}
