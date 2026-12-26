// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8234, #8395) The first step of a String method that defers to its argument's @@method, in a program that names
 * Symbol, where any object may hold one: GetMethod(`operand`, @@`name`) and its Call (e.g. §22.1.3.19 step 2). (#8410)
 * Its lookup is IsRegExp's too.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { RegExpSymbolMethod } from "../../runtime/contracts/regexp-symbol-methods.js";
import { wellKnownSymbolGet } from "./dynamic-member-access.js";
import { unmodelledKeyPath } from "./unmodelled-keys.js";
import { requireCallable } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, operand as argument, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { objectOperation } from "./dynamic-object-operations.js";
import { byProxy } from "./proxy-dispatch.js";
import { mayBeProxy } from "./proxy-target-checks.js";
import { regExpCreate } from "./dynamic-regexp-construction.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";
import { argumentString } from "./string-operands.js";

/** Get(`object`, @@`name`) by the built-in `method`; a proxy answers it by its [[Get]]. */
export const getSymbolProperty =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string, object: IrValueId, name: RegExpSymbolMethod["name"]): Arm =>
  (result) => {
    const key = b.fresh();
    const trapped =
      (proxy: IrValueId): Arm =>
      (r) => [objectOperation(b, "get", [proxy, key, proxy], r)];
    const ordinary =
      (held: IrValueId): Arm =>
      (r) => {
        const path = unmodelledKeyPath(b, instr, held, key, false);
        return [
          ...path.instrs,
          b.branch(
            path.unmodelled,
            (s) => b.abort(instr, `${method}: unknown @@${name} lookup`, s),
            (s) => wellKnownSymbolGet(b.memberAccess, instr, held, name, key, s),
            r,
            CARRIER,
          ),
        ];
      };
    const read = mayBeProxy(b, object) ? byProxy(b, instr, object, trapped, ordinary, CARRIER) : ordinary(object);
    return [...wellKnownSymbol(b, name, key), ...read(result)];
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
  const invoke: Arm = (r) => {
    const passed = args.map((value) => argument(b, instr, value));
    return [
      ...passed.flatMap(({ instrs }) => instrs),
      ...callbackCall(
        b,
        instr,
        `String.prototype.${name}`,
        method,
        operand,
        passed.map(({ value }) => value),
        r,
      ),
    ];
  };
  const present: Arm = (r) => requireCallable(b, instr, method, `Symbol.${name} is not callable`, invoke, r);
  return [
    ...b.answeringProxies.splitKinds(
      instr,
      operand,
      (k) => IS_OBJECT[k],
      getSymbolProperty(b, instr, `String.prototype.${name}`, operand, name),
      () => (s) => [b.intrinsic(instr, "js.value.undefined", [], s)],
      method,
      CARRIER,
    ),
    ...b.anyKind(instr, ["undefined", "null"], method, absent),
    b.branch(absent, ordinary, present, result, CARRIER),
  ];
}

/**
 * (#8903) String.prototype[`name`] of `receiver` past the @@`name` of its argument: ToString(`receiver`), then
 * Invoke(RegExpCreate(`pattern`, `flags`), @@`name`), whose method a program may have replaced on %RegExp.prototype%.
 */
export const byCreatedRegExp =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    name: RegExpSymbolMethod["name"],
    receiver: IrValueId,
    pattern: IrValueId | undefined,
    flags: string,
  ): Arm =>
  (result) => {
    const [subject, made] = [b.fresh(), b.fresh()];
    const outside: Arm = (r) =>
      b.abort(instr, `String.prototype.${name} with a pattern outside the run-time compiler`, r);
    const absent: Arm = (r) => typeErrorAnswer(b, instr, `RegExp.prototype[Symbol.${name}] is not a function`, r);
    return [
      ...argumentString(b, instr, receiver, subject),
      ...regExpCreate(b, instr, pattern, flags, outside)(made),
      ...bySymbolMethod(b, instr, name, made, [subject], absent, result),
    ];
  };
