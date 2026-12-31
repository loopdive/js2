// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8987) Internal slots that no method or getter of the language shows without another effect. js2's part of Node asks
 * for them in `util.types` and `util.inspect`: `__js2wasm_has_slot(value, "promise")` whether a value has one,
 * `__js2wasm_slot(value, "promiseState")` what is in it, `undefined` where the value has none.
 */
import type { IrInstr, IrType, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, type RealmBrand } from "../../shared/contracts/realm-brands.js";
import { PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import { brandOfKinds, constant, undefinedAnswer, type Call } from "./builtin-method-algorithms.js";
import { COLLECTION_ITERATOR_KINDS, ITERATOR_OBJECTS, type IteratorObjectKind } from "./builtin-prototype-keys.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { isPromise } from "./dynamic-promise-jobs.js";
import { copyIterator, iteratorKind } from "./dynamic-iterator-objects.js";
import { byLink } from "./prototype-chain-links.js";
import { hasBrand, realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, numberConst } from "./dynamic-value-types.js";

export const HAS_SLOT_ENTRY = "__js2wasm_has_slot";
export const SLOT_ENTRY = "__js2wasm_slot";

type SlotArm = (b: ObjectStaticBuilders, instr: Call, kind: CarrierKind) => Arm;
type SlotTable = Readonly<Record<string, SlotArm>>;

/** A value of an object kind has the brand. */
const branded =
  (brand: RealmBrand): SlotArm =>
  (b, instr, kind) =>
    brandOfKinds(b, instr.args[0]!, [kind], brand);

/** `found` where the value is a promise, from its state, else `none`. */
const ofPromise =
  (
    found: (b: ObjectStaticBuilders, instr: Call, state: IrValueId) => Arm,
    none: SlotArm,
    resultType: IrType,
  ): SlotArm =>
  (b, instr, kind) => {
    const other = none(b, instr, kind);
    if (!isOrdinaryObject(kind) || !holdsFamily(b.program, "promise")) return other;
    return (result) => {
      const [state, valid] = [b.fresh(), b.fresh()];
      return [
        ...isPromise(b, instr.args[0]!, state, valid),
        b.branch(valid, found(b, instr, state), other, result, resultType),
      ];
    };
  };

/** `found` where the value is a proxy, else `none`: so also an object whose prototype is one, which has its kind. */
const ofProxy =
  (found: (b: ObjectStaticBuilders, instr: Call) => Arm, none: SlotArm, resultType: IrType): SlotArm =>
  (b, instr, kind) => {
    const other = none(b, instr, kind);
    return kind === "proxy" ? byLink(b, instr.args[0]!, () => other, found(b, instr), resultType) : other;
  };

/** `found` where the value is a Map or Set iterator, else `undefined`. */
const ofIterator =
  (found: (b: ObjectStaticBuilders, instr: Call, family: IteratorObjectKind) => Arm): SlotArm =>
  (b, instr, kind) => {
    const none = undefinedAnswer(b, instr);
    if (!isOrdinaryObject(kind) || !holdsFamily(b.program, "collectionIterator")) return none;
    return COLLECTION_ITERATOR_KINDS.reduce<Arm>(
      (other, family) => (result) => {
        const is = b.fresh();
        const brand = REALM_BRAND[ITERATOR_OBJECTS[family].brand];
        return [
          ...hasBrand(b, instr.args[0]!, brand, is),
          b.branch(is, found(b, instr, family), other, result, CARRIER),
        ];
      },
      none,
    );
  };

const no: SlotArm = () => constant(false);

/** By the name `HAS_SLOT_ENTRY` gives a slot: the test of a value of each kind. */
const TESTS: SlotTable = {
  arguments: branded(REALM_BRAND.arguments),
  asyncGenerator: branded(REALM_BRAND.asyncGenerator),
  generator: branded(REALM_BRAND.generator),
  mapIterator: branded(REALM_BRAND.mapIterator),
  promise: ofPromise(() => constant(true), no, BOOLEAN),
  proxy: ofProxy(() => constant(true), no, BOOLEAN),
  setIterator: branded(REALM_BRAND.setIterator),
};

const proxySlot = (feature: "js.object.proxy-target" | "js.object.proxy-handler"): SlotArm =>
  ofProxy((_b, instr) => (result) => [realmCall(feature, [instr.args[0]!], result)], undefinedAnswer, CARRIER);

/** The result of the call's promise where `state` is a settled one's, else `undefined`. */
const promiseResult = (b: ObjectStaticBuilders, instr: Call, state: IrValueId): Arm => {
  const [pending, settled] = [b.fresh(), b.fresh()];
  const read: Arm = (result) => [realmCall("js.object.promise-result", [instr.args[0]!], result)];
  return (result) => [
    numberConst(PROMISE_STATE.pending, pending),
    { kind: "binary", op: "f64.ne", lhs: state, rhs: pending, result: settled, resultType: BOOLEAN },
    b.branch(settled, read, undefinedAnswer(b, instr), result, CARRIER),
  ];
};

/** By the name `SLOT_ENTRY` gives a slot: its value in a value of each kind. */
const READS: SlotTable = {
  /** (#9096) An iterator that goes on where the value is, so that it can be read to its end in place of the value. */
  iteratorCopy: ofIterator((b, instr, family) => copyIterator(b, family, instr.args[0]!)),
  /** An index in `ITERATION_KINDS`. */
  iteratorKind: ofIterator((b, instr) => (result) => {
    const [kind, number] = [b.fresh(), b.fresh()];
    return [
      iteratorKind(instr.args[0]!, kind),
      { kind: "unary", op: "f64.convert_i32_s", rand: kind, result: number, resultType: F64 },
      b.intrinsic(instr, "js.number.box", [number], result),
    ];
  }),
  /** A number of `PROMISE_STATE`. */
  promiseState: ofPromise(
    (b, instr, state) => (result) => [b.intrinsic(instr, "js.number.box", [state], result)],
    undefinedAnswer,
    CARRIER,
  ),
  promiseResult: ofPromise(promiseResult, undefinedAnswer, CARRIER),
  proxyTarget: proxySlot("js.object.proxy-target"),
  /** (#8254) `undefined` where the proxy is revoked; its target stays. */
  proxyHandler: proxySlot("js.object.proxy-handler"),
};

/** The helper of a call of `entry` that names the slot `slot`, or undefined where `entry` knows no such slot. */
export const slotHelper = (entry: typeof HAS_SLOT_ENTRY | typeof SLOT_ENTRY, slot: string): string | undefined =>
  Object.hasOwn(entry === SLOT_ENTRY ? READS : TESTS, slot) ? `${entry}:${slot}` : undefined;

const algorithms = (entry: string, table: SlotTable, resultType: IrType) =>
  Object.entries(table).map(
    ([slot, arm]) =>
      [
        `${entry}:${slot}`,
        (b: ObjectStaticBuilders, instr: Call): IrInstr[] => {
          const value = instr.args[0]!;
          const ofKind = (kind: CarrierKind, result: IrValueId) => arm(b, instr, kind)(result);
          const kinds = b.kinds.kindsOf(value);
          return b.answeringProxies.kindChain(instr, value, instr.result!, ofKind, kinds, resultType);
        },
      ] as const,
  );

/** The legalized helper calls of both entries, one for each slot, over the kinds of their argument. */
export const INTERNAL_SLOT_ALGORITHMS = [
  ...algorithms(HAS_SLOT_ENTRY, TESTS, BOOLEAN),
  ...algorithms(SLOT_ENTRY, READS, CARRIER),
];
