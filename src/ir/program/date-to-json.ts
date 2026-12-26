// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8903) §21.4.4.37 Date.prototype.toJSON, which a call of it and `JSON.stringify` of a Date share. */
import { DATE_TO_ISO_STRING } from "../../shared/contracts/date-components.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { arrayLikeObject } from "./dynamic-array-like.js";
import { builtinMethodChain, identityTest, receiverKinds } from "./dynamic-builtin-methods.js";
import { dateFieldMethod } from "./dynamic-date.js";
import { objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, namedKey } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, booleanConst, booleanOf, nullConst } from "./dynamic-value-types.js";

const METHOD = "Date.prototype.toJSON";

/** Whether the primitive `value` has an ISO text to ask for: any but NaN and the infinities, whose own difference is NaN. */
function hasText(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const finite: Arm = (r) => {
    const [number, difference] = [b.fresh(), b.fresh()];
    return [
      ...b.toNumber(instr, value, number, ["number"]),
      { kind: "binary", op: "f64.sub", lhs: number, rhs: number, result: difference, resultType: F64 },
      booleanOf("f64.eq", difference, difference, r),
    ];
  };
  return b.kindChain(
    instr,
    value,
    result,
    (kind, r) => (kind === "number" ? finite(r) : [booleanConst(true, r)]),
    b.kinds.kindsOf(value),
    BOOLEAN,
  );
}

/**
 * ToObject of the receiver, `null` where its primitive (hint number) is a non-finite Number, else the answer of its
 * `toISOString`: the realm's own in place, any other through the dispatcher.
 */
export function dateToJson(b: ObjectStaticBuilders, call: InPlaceCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, detached } = call;
  const [object, valid] = [b.fresh(), b.fresh()];
  const kinds = receiverKinds(b, receiver, detached);
  const toObject = arrayLikeObject(b, instr, receiver, kinds, `${METHOD} receiver`, undefined, object);
  const primitive = b.primitiveOf(instr, object, "number");
  const isoString: Arm = (r) => {
    const method = b.fresh();
    const key = namedKey(b, DATE_TO_ISO_STRING);
    const own = () =>
      identityTest(b, instr, realmMethodId("Date.prototype", DATE_TO_ISO_STRING), method, (s) =>
        dateFieldMethod(b, { instr, receiver: object, args: [], detached: true }, DATE_TO_ISO_STRING, s),
      );
    const other: Arm = (s) => callbackCall(b, instr, METHOD, method, object, [], s);
    return [
      ...key.instrs,
      objectOperation(b, "get", [object, key.key, object], method),
      ...builtinMethodChain(b, [own], other, CARRIER)(r),
    ];
  };
  return [
    ...toObject,
    ...primitive.instrs,
    ...hasText(b, instr, primitive.value, valid),
    b.branch(valid, isoString, (r) => [nullConst(r)], result, CARRIER),
  ];
}
