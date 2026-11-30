// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorThen, type RealmConstruction } from "./dynamic-realm-calls.js";
import { isOrdinaryObject } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

/** Date construction with one already evaluated argument. Copy Date slots without invoking user methods. */
export function dynamicDateConstruction(
  b: ObjectStaticBuilders & { toNumber(instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] },
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  const input = args[0];
  if (instr.kind !== "dyn.construct" || input === undefined || args.length !== 1)
    return b.abort(instr, "Date clock, calendar and call forms are unavailable", result);
  return b.kindChain(
    instr,
    input,
    result,
    (kind, r) => {
      const time = b.fresh();
      const create = realmCall("js.object.create-date", [time], r);
      if (kind === "number" || kind === "boolean" || kind === "null" || kind === "undefined")
        return [...b.toNumber(instr, input, time), create];
      const unsupported = (s: IrValueId) => b.abort(instr, "Date construction needs string parsing or ToPrimitive", s);
      if (!isOrdinaryObject(kind)) return unsupported(r);
      const date = b.fresh();
      return [
        ...b.selectorCall("js.object.has-brand", [input], REALM_BRAND.date, date),
        b.branch(
          date,
          (s) => [realmCall("js.object.date-time", [input], time), { ...create, result: s }],
          unsupported,
          r,
          CARRIER,
        ),
      ];
    },
    b.kinds.kindsOf(input),
    CARRIER,
  );
}

/** Date.prototype.getTime and valueOf both execute ThisTimeValue. */
export function dateTimeMethod(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, detached } = call;
  const wrongReceiver = (r: IrValueId) =>
    typeErrorThen(
      { ...b, carrier: CARRIER },
      "this is not a Date object",
      b.intrinsic(instr, "js.value.undefined", [], r),
    );
  return b.kindChain(
    instr,
    receiver,
    result,
    (kind, r) => {
      if (!isOrdinaryObject(kind)) return wrongReceiver(r);
      const [date, time] = [b.fresh(), b.fresh()];
      return [
        ...b.selectorCall("js.object.has-brand", [receiver], REALM_BRAND.date, date),
        b.branch(
          date,
          (s) => [realmCall("js.object.date-time", [receiver], time), b.intrinsic(instr, "js.number.box", [time], s)],
          wrongReceiver,
          r,
          CARRIER,
        ),
      ];
    },
    receiverKinds(b, receiver, detached),
    CARRIER,
  );
}
