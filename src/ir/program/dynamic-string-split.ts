// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, REGEXP_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { stringMethodReceiver, type BuiltinCall } from "./builtin-method-algorithms.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

const UNLIMITED = 0xffffffff;

export function split(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [separator, limit],
  } = call;
  if (separator !== undefined && b.program.objects.namesSymbol) return gap("String split with a possible Symbol.split");
  const regexp =
    separator !== undefined && holdsFamily(b.program, "regexp") && b.kinds.kindsOf(separator).includes("object");
  if (regexp && !b.program.objects.defaultRegExpSplit) return gap("String split with a modified RegExp protocol");
  return stringMethodReceiver(
    b,
    call,
    "split",
    (r) => {
      const [text, subject, count] = Array.from({ length: 3 }, b.fresh);
      const plain = (answer: IrValueId): IrInstr[] => {
        const needle = b.fresh();
        return [
          ...splitArgument(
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
          realmCall("js.object.string-split", [subject, needle, count], answer),
        ];
      };
      return [
        ...b.stringOf(instr, receiver, text),
        carried(text, subject),
        ...splitArgument(
          b,
          instr,
          limit,
          (s) => [numberConst(UNLIMITED, s)],
          (v, s) => b.toNumber(instr, v, s),
          count,
          F64,
        ),
        ...(regexp ? regExpSplit(b, call, separator!, subject, count, plain, r) : plain(r)),
      ];
    },
    result,
  );
}

function regExpSplit(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  separator: IrValueId,
  subject: IrValueId,
  count: IrValueId,
  plain: (result: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const object = b.holds(call.instr, separator, ["object"]);
  const branded = b.fresh();
  // The unbranded intrinsic still inherits @@split. Its default matcher is the empty pattern.
  const intrinsic = identityTest(b, call.instr, REGEXP_PROTOTYPE_ID, separator, (r) => {
    const [text, needle] = [b.fresh(), b.fresh()];
    return [b.text("", text), carried(text, needle), realmCall("js.object.string-split", [subject, needle, count], r)];
  });
  const unbranded = (r: IrValueId): IrInstr[] => [
    ...intrinsic.instrs,
    b.branch(intrinsic.cond, intrinsic.answer, plain, r, CARRIER),
  ];
  const execute = (r: IrValueId) => [realmCall("js.object.regexp-split", [subject, separator, count], r)];
  return [
    ...object.instrs,
    b.branch(
      object.cond,
      (r) => b.selectorCall("js.object.has-brand", [separator], REALM_BRAND.regexp, r),
      (r) => [{ kind: "const", value: { kind: "bool", value: false }, result: r, resultType: BOOLEAN }],
      branded,
      BOOLEAN,
    ),
    b.branch(branded, execute, unbranded, result, CARRIER),
  ];
}

function splitArgument(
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
  return [...undefinedValue.instrs, b.branch(undefinedValue.cond, absent, (r) => present(value, r), result, type)];
}
