// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8234, #8395) The first step of a String method that defers to its argument's @@method, in a program that names
 * Symbol, where any object may hold one: GetMethod(`operand`, @@`name`) and its Call (e.g. §22.1.3.19 step 2). (#8410)
 * Its lookup is IsRegExp's too.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { RegExpSymbolMethod } from "../../runtime/contracts/regexp-symbol-methods.js";
import { unmodelledKeyPath, wellKnownSymbolGet } from "./dynamic-member-access.js";
import { type ObjectStaticBuilders, byProxy } from "./dynamic-object-statics.js";
import { proxyInvoke } from "./dynamic-proxy-invocation.js";
import { callbackCall, operand as argument, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER } from "./dynamic-value-types.js";

/** Get(`object`, @@`name`) of an object that is no Proxy, by the built-in `method`. */
export const getSymbolProperty =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string, object: IrValueId, name: RegExpSymbolMethod["name"]): Arm =>
  (result) => {
    const key = b.fresh();
    const path = unmodelledKeyPath(b, instr, object, key, false);
    return [
      ...wellKnownSymbol(b, name, key),
      ...path.instrs,
      b.branch(
        path.unmodelled,
        (r) => b.abort(instr, `${method}: unknown @@${name} lookup`, r),
        (r) => wellKnownSymbolGet(b.memberAccess, instr, object, name, key, r),
        result,
        CARRIER,
      ),
    ];
  };

/**
 * Call(`operand`[@@`name`], `operand`, `args`) into `result` where that method is neither `undefined` nor `null`, else
 * `ordinary`. A primitive operand has no lookup: its prototype holds none of these methods.
 */
export function bySymbolMethod(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: RegExpSymbolMethod["name"],
  operand: IrValueId,
  args: readonly (IrValueId | undefined)[],
  ordinary: Arm,
  result: IrValueId,
): IrInstr[] {
  const [method, absent] = [b.fresh(), b.fresh()];
  /** `call` with the arguments, an absent one as `undefined`. */
  const passing =
    (call: (values: readonly IrValueId[]) => Arm): Arm =>
    (r) => {
      const passed = args.map((value) => argument(b, instr, value));
      return [...passed.flatMap(({ instrs }) => instrs), ...call(passed.map(({ value }) => value))(r)];
    };
  const invoke = passing(
    (values) => (r) => callbackCall(b, instr, `String.prototype.${name}`, method, operand, values, r),
  );
  const unproxied: Arm = (r) =>
    b.splitKinds(
      instr,
      method,
      (k) => k === "function",
      invoke,
      () => (s) => typeErrorAnswer(b, instr, `Symbol.${name} is not callable`, s),
      r,
      CARRIER,
      b.admitted,
    );
  const present = b.kinds.kindsOf(method).includes("proxy")
    ? byProxy(
        b,
        instr,
        method,
        (proxy) => passing((values) => proxyInvoke(b, instr, proxy, values, operand)),
        () => unproxied,
        CARRIER,
      )
    : unproxied;
  return [
    ...b.splitKinds(
      instr,
      operand,
      (k) => k === "object" || k === "function",
      getSymbolProperty(b, instr, `String.prototype.${name}`, operand, name),
      () => (s) => [b.intrinsic(instr, "js.value.undefined", [], s)],
      method,
      CARRIER,
    ),
    ...b.anyKind(instr, ["undefined", "null"], method, absent),
    b.branch(absent, ordinary, present, result, CARRIER),
  ];
}
