// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { stringMethodReceiver, type BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

/** String.prototype.split with a separator whose @@split lookup is known to be absent. */
export function split(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [separator, limit],
  } = call;
  if (separator !== undefined && b.program.objects.namesSymbol) return gap("String split with a possible Symbol.split");
  if (separator !== undefined && holdsFamily(b.program, "regexp") && b.kinds.kindsOf(separator).includes("object"))
    return gap("String split with a possible RegExp separator");
  return stringMethodReceiver(
    b,
    call,
    "split",
    (r) => {
      const [text, subject, needle, count] = Array.from({ length: 4 }, b.fresh);
      return [
        ...b.stringOf(instr, receiver, text),
        carried(text, subject),
        ...argumentOrDefault(
          b,
          instr,
          limit,
          (s) => [numberConst(0xffffffff, s)],
          (v, s) => b.toNumber(instr, v, s),
          count,
          F64,
        ),
        ...argumentOrDefault(
          b,
          instr,
          separator,
          (s) => [{ kind: "const", value: { kind: "null", ty: CARRIER }, result: s, resultType: CARRIER }],
          (v, s) => {
            const converted = b.fresh();
            return [...b.stringOf(instr, v, converted), carried(converted, s)];
          },
          needle,
          CARRIER,
        ),
        realmCall("js.object.string-split", [subject, needle, count], r),
      ];
    },
    result,
  );
}

function argumentOrDefault(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  absent: (result: IrValueId) => IrInstr[],
  present: (value: IrValueId, result: IrValueId) => IrInstr[],
  result: IrValueId,
  type: typeof F64 | typeof CARRIER,
): IrInstr[] {
  if (value === undefined) return absent(result);
  const undefinedValue = b.holds(instr, value, ["undefined"]);
  return [...undefinedValue.instrs, b.branch(undefinedValue.cond, absent, (s) => present(value, s), result, type)];
}
