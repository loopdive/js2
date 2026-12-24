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
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { forEachKey } from "./own-key-loop.js";
import { ownKeyList, unlessStringObject } from "./own-property-guards.js";
import { ownDescriptor, unlessDescriptorFlag } from "./dynamic-descriptor-objects.js";
import { invariant, ordinaryTarget } from "./proxy-target-checks.js";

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
 * Steps 9-23 for the keys `answered` and the trap's `target` (no proxy): no key twice; every non-configurable own key
 * of the target among them; and where the target is not extensible, its own keys and no others. No program code runs
 * between these reads, so their order is free.
 */
function checkAgainstTarget(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  answered: IrValueId,
): IrInstr[] {
  const [seen, word, extensible] = [b.fresh(), b.fresh(), b.fresh()];
  const holds: Arm = (r) => [booleanConst(true, r)];
  const fails: Arm = (r) => [booleanConst(false, r)];
  const answeredKey = (key: IrValueId): IrInstr[] => {
    const [twice, extra] = [b.fresh(), b.fresh()];
    const unknown: Arm = (r) => {
      const descriptor = b.fresh();
      return [
        ...ownDescriptor(b, instr, target, key, (read) => (s) => [carried(read, s)])(descriptor),
        ...b.kindTest(instr, "undefined", descriptor, r),
      ];
    };
    return [
      realmCall("js.object.has", [seen, key], twice),
      invariant(b, instr, TRAP, twice),
      realmCall("js.object.define-data", [seen, key, key, word]),
      b.branch(extensible, fails, unknown, extra, BOOLEAN),
      invariant(b, instr, TRAP, extra),
    ];
  };
  const targetKey = (key: IrValueId): IrInstr[] => {
    const [present, descriptor, missing] = [b.fresh(), b.fresh(), b.fresh()];
    const required: Arm = (r) => [
      realmCall("js.object.own-descriptor", [target, key], descriptor),
      ...unlessDescriptorFlag(b, instr, descriptor, "configurable", holds, r),
    ];
    return [
      realmCall("js.object.has", [seen, key], present),
      b.branch(present, fails, (r) => [b.branch(extensible, required, holds, r, BOOLEAN)], missing, BOOLEAN),
      invariant(b, instr, TRAP, missing),
    ];
  };
  return [
    realmCall("js.object.create-null", [], seen),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    realmCall("js.object.is-extensible", [target], extensible),
    ...forEachKey(b, instr, "trap key", (r) => [carried(answered, r)], answeredKey),
    ...forEachKey(b, instr, "target key", ownKeyList(b, instr, b.program, target, "js.object.own-keys"), targetKey),
  ];
}

/** §10.5.11 [[OwnPropertyKeys]]: a new realm array of the trap's keys, or the target's own list without a trap. */
export function ownKeys(b: ObjectStaticBuilders, instr: IrInstr): InternalMethod {
  return {
    trap: TRAP,
    resultType: CARRIER,
    operands: [],
    called: (target, answer, result) => {
      const checked =
        (ordinary: IrValueId): Arm =>
        (r) => [...checkAgainstTarget(b, instr, ordinary, result), b.intrinsic(instr, "js.value.undefined", [], r)];
      return [
        ...answeredKeys(b, instr, answer)(result),
        ...ordinaryTarget(b, instr, target, checked, CARRIER)(b.fresh()),
      ];
    },
    forward: (target) => ownKeyList(b, instr, b.program, target, "js.object.own-keys"),
  };
}
