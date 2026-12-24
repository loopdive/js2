// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8987) Internal slots that no method or getter of the language shows without another effect. js2's part of Node asks
 * for them in `util.types` and `util.inspect`: `__js2wasm_has_slot(value, "promise")` whether a value has one,
 * `__js2wasm_slot(value, "promiseState")` what is in it, `undefined` where the value has none.
 */
import type { IrInstr, IrType, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, type RealmBrand } from "../../shared/contracts/realm-brands.js";
import { PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import { brandOfKind, constant, undefinedAnswer, type Call } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, numberConst } from "./dynamic-value-types.js";

export const HAS_SLOT_ENTRY = "__js2wasm_has_slot";
export const SLOT_ENTRY = "__js2wasm_slot";

type SlotArm = (b: ObjectStaticBuilders, instr: Call, kind: CarrierKind) => Arm;
type SlotTable = Readonly<Record<string, SlotArm>>;

/** A value of an object kind has the brand. */
const branded =
  (brand: RealmBrand): SlotArm =>
  (b, instr, kind) =>
    brandOfKind(b, instr.args[0]!, kind, brand);

const isPromise: SlotArm = (b, instr, kind) => {
  if (!isOrdinaryObject(kind) || !holdsFamily(b.program, "promise")) return constant(false);
  return (result) => {
    const [state, none] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.promise-state", [instr.args[0]!], state),
      numberConst(PROMISE_STATE.none, none),
      { kind: "binary", op: "f64.ne", lhs: state, rhs: none, result, resultType: BOOLEAN },
    ];
  };
};

/** By the name `HAS_SLOT_ENTRY` gives a slot: the test of a value of each kind. */
const TESTS: SlotTable = {
  arguments: branded(REALM_BRAND.arguments),
  asyncGenerator: branded(REALM_BRAND.asyncGenerator),
  generator: branded(REALM_BRAND.generator),
  mapIterator: branded(REALM_BRAND.mapIterator),
  promise: isPromise,
  proxy: (_b, _instr, kind) => constant(kind === "proxy"),
  setIterator: branded(REALM_BRAND.setIterator),
};

const proxySlot =
  (feature: "js.object.proxy-target" | "js.object.proxy-handler"): SlotArm =>
  (b, instr, kind) =>
    kind === "proxy" ? (result) => [realmCall(feature, [instr.args[0]!], result)] : undefinedAnswer(b, instr);

const promiseSlot =
  (read: (b: ObjectStaticBuilders, instr: Call) => Arm): SlotArm =>
  (b, instr, kind) => {
    const none = undefinedAnswer(b, instr);
    if (!isOrdinaryObject(kind) || !holdsFamily(b.program, "promise")) return none;
    return (result) => {
      const promise = b.fresh();
      return [...isPromise(b, instr, kind)(promise), b.branch(promise, read(b, instr), none, result, CARRIER)];
    };
  };

/** By the name `SLOT_ENTRY` gives a slot: its value in a value of each kind. */
const READS: SlotTable = {
  /** A number of `PROMISE_STATE`. */
  promiseState: promiseSlot((b, instr) => (result) => {
    const state = b.fresh();
    return [
      realmCall("js.object.promise-state", [instr.args[0]!], state),
      b.intrinsic(instr, "js.number.box", [state], result),
    ];
  }),
  /** Of a settled promise only. */
  promiseResult: promiseSlot((_b, instr) => (result) => [
    realmCall("js.object.promise-result", [instr.args[0]!], result),
  ]),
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
