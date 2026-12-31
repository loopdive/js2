// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8624) The calls `x.m(…)` of a String.prototype method in a program that leaves String.prototype as the realm made
 * it (`LegalizationProgram.stringMethodsArePristine`). Where `x` is a string, reading `m` can only find the realm's
 * method and has no effect: the read is left out and the call is the method's algorithm. One test of `x`, where the
 * callee is read, decides for both; any other value takes the read and the call of every other program.
 *
 * (#9707) In any other program the test asks the entry of String.prototype, too, whether it still holds the realm's
 * method, for the calls that read a code unit: finding the method is most of their time.
 *
 * What the call answers keeps its type: a number leaves both arms unboxed and is followed into the sums and the locals
 * it reaches (`carrier-kind-flow.ts`), and a Boolean that is only tested is the test.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import { nativeStringMethod, wrapperMethodId } from "./builtin-prototype-keys.js";
import type { DirectMethodCalls } from "./direct-method-calls.js";
import type { CallAnswer } from "./carrier-kind-flow.js";
import { inCarrierForm } from "./dynamic-carrier-types.js";
import { isRealmFunction } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";
import { answersTruth, stringMethod, stringMethodAnswer } from "./string-method-algorithms.js";

type Expand = (instr: IrInstr) => readonly IrInstr[];
type MemberGet = Extract<IrInstr, { kind: "dyn.member_get" }>;
type Truthy = Extract<IrInstr, { kind: "dyn.truthy" }>;

/** A string method's call: the read of its callee, the property that is read, and the method that a string has there. */
export interface StringCall {
  readonly read: MemberGet;
  readonly property: string;
  readonly name: NonNullable<ReturnType<typeof nativeStringMethod>>;
}

/** The tests (ToBoolean) that are the only use of a string method's answer, by that answer. */
function answerTests(
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  calls: ReadonlyMap<IrValueId, StringCall>,
  useCounts: ReadonlyMap<IrValueId, number>,
): Map<IrValueId, Truthy> {
  const tests = new Map<IrValueId, Truthy>();
  for (const instr of definitions.values()) {
    if (instr.kind === "dyn.truthy" && calls.has(instr.value) && useCounts.get(instr.value) === 1)
      tests.set(instr.value, instr);
  }
  return tests;
}

export function directStringCalls(
  b: ObjectStaticBuilders,
  definitions: Map<IrValueId, IrInstr>,
  useCounts: ReadonlyMap<IrValueId, number>,
  expand: Expand,
  calls: ReadonlyMap<IrValueId, StringCall>,
): DirectMethodCalls {
  if (!calls.size) return { expand, answerOf: () => undefined, isCallee: () => false };
  const isPristine = b.program.stringMethodsArePristine === true;
  const callees = new Map([...calls.values()].map(({ read, name }) => [read.result!, name]));
  /** Only tests that a call answers itself stay here once the call is met. */
  const tests = answerTests(definitions, calls, useCounts);
  const answerOf: CallAnswer = (call, kindsOf) => {
    const stringCall = calls.get(call.result!);
    if (stringCall === undefined || !isPristine) return undefined;
    const { read, property, name } = stringCall;
    const receiver = kindsOf(read.recv);
    const isRealms = receiver.every((kind) => kind === "string") || b.program.memberIsRealms?.(property) === true;
    const answer = isRealms ? stringMethodAnswer(name, receiver) : undefined;
    return answer && (receiver.length === 0 ? [] : [answer]);
  };

  /** By callee: whether its receiver is a string, `true` where that is known without a test. */
  const receiverIsString = new Map<IrValueId, IrValueId | true>();
  /** `arm` over `value` as one of `kinds`. */
  const narrowed =
    (
      value: IrValueId,
      kinds: readonly CarrierKind[],
      arm: (alias: IrValueId, r: IrValueId) => readonly IrInstr[],
    ): Arm =>
    (r) => {
      const alias = b.fresh();
      const copy = carried(value, alias);
      definitions.set(alias, copy);
      b.kinds.learn(alias, kinds);
      return [copy, ...arm(alias, r)];
    };
  /** `arm` over the receiver `value` of the general call: a string only where its method may be another one. */
  const asOther = (value: IrValueId, arm: (alias: IrValueId, r: IrValueId) => readonly IrInstr[]) =>
    narrowed(
      value,
      b.kinds.kindsOf(value).filter((kind) => !isPristine || kind !== "string"),
      arm,
    );
  /** Whether the receiver of `read` is a string whose method `name` is the realm's, and what the callee is then. */
  const findsRealms = (read: MemberGet, name: StringCall["name"]): ReturnType<typeof b.holds> & { callee: Arm } => {
    const isString = b.holds(read, read.recv, ["string"]);
    if (isPristine || isString.known === false)
      return { ...isString, callee: (r) => [b.unreadAnswer(read, r, CARRIER)] };
    const found = b.fresh();
    const { instrs, cond } = isRealmFunction(b, read, wrapperMethodId("String", name), found);
    const probe = realmCall("js.object.try-read-string-prototype-data", [read.recv, read.key], found);
    return { instrs: [probe, ...instrs], cond, known: undefined, callee: (r) => [carried(found, r)] };
  };

  const readCallee = (instr: MemberGet, name: StringCall["name"]): readonly IrInstr[] => {
    const { instrs, cond, known, callee: realms } = findsRealms(instr, name);
    if (known === false) return expand(instr);
    const callee = instr.result!;
    receiverIsString.set(callee, known ?? cond);
    if (known) return realms(callee);
    const read = asOther(instr.recv, (recv, r) => expand({ ...instr, recv, result: r }).map(inCarrierForm));
    return [...instrs, b.branch(cond, realms, read, callee, CARRIER)];
  };

  const call = (instr: Call, { read, name }: StringCall): readonly IrInstr[] => {
    const result = instr.result!;
    const [, callee, ...args] = instr.args as [IrValueId, IrValueId, ...IrValueId[]];
    const isString = receiverIsString.get(read.result!);
    const test = tests.get(result);
    const asTest = test !== undefined && isString !== undefined && answersTruth(b, name, args);
    if (!asTest) tests.delete(result);
    if (isString === undefined) return expand(instr);

    const form = asTest ? "truth" : "carrier";
    const onString = narrowed(read.recv, ["string"], (receiver, r) =>
      stringMethod(b, { instr, callee, receiver, args, detached: false }, name, r, form),
    );
    const onOther = asOther(read.recv, (receiver, r) =>
      expand({ ...instr, args: [receiver, callee, ...args], result: r }).map(inCarrierForm),
    );
    /** `arm`, a carrier, as what `id` makes of it. */
    const converted =
      (arm: Arm, id: "js.value.to_boolean" | "js.number.unbox"): Arm =>
      (r) => {
        const value = b.fresh();
        return [...arm(value), b.intrinsic(instr, id, [value], r)];
      };
    if (isString === true) return onString(asTest ? test.result! : result);
    if (asTest) return [b.branch(isString, onString, converted(onOther, "js.value.to_boolean"), test.result!, BOOLEAN)];
    const kinds = b.kinds.kindsOf(result);
    if (kinds.length > 1 || kinds[0] !== "number") return [b.branch(isString, onString, onOther, result, CARRIER)];
    const [number, unbox] = [b.fresh(), "js.number.unbox"] as const;
    return [
      b.branch(isString, converted(onString, unbox), converted(onOther, unbox), number, F64),
      b.intrinsic(instr, "js.number.box", [number], result),
    ];
  };

  return {
    isCallee: (value) => callees.has(value),
    answerOf,
    expand: (instr) => {
      const callee = instr.kind === "dyn.member_get" ? callees.get(instr.result!) : undefined;
      if (callee !== undefined) return readCallee(instr as MemberGet, callee);
      if (instr.kind === "dyn.truthy" && tests.has(instr.value)) return [];
      const stringCall = instr.kind === "call" ? calls.get(instr.result!) : undefined;
      return stringCall ? call(instr as Call, stringCall) : expand(instr);
    },
  };
}
