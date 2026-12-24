// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9077) The realm's two `@@toPrimitive` methods: Date.prototype's (§21.4.4.45) and Symbol.prototype's (§20.4.3.5).
 * The realm holds them where the source reads `Symbol.toPrimitive` by name, or a query lists a built-in's own keys.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { DATE_TO_PRIMITIVE_ID, SYMBOL_TO_PRIMITIVE_ID } from "./builtin-prototype-keys.js";
import type { Algorithm, BuiltinCall } from "./builtin-method-algorithms.js";
import { identityRung, receiverKinds } from "./dynamic-builtin-methods.js";
import { thisFamilyValue } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, holdsFamily, holdsToPrimitiveMethods, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { toPrimitiveVariant, type ToPrimitiveHint } from "./to-primitive-variants.js";

/** OrdinaryToPrimitive of the call's `this` under `hint`, or the TypeError of one that is no object. */
const convertThis =
  (b: ObjectStaticBuilders, { instr, receiver, detached }: BuiltinCall, hint: ToPrimitiveHint): Arm =>
  (result) =>
    b.kindChain(
      instr,
      receiver,
      result,
      (kind, r) =>
        IS_OBJECT[kind]
          ? b.ordinaryPrimitive(instr, receiver, toPrimitiveVariant(kind, hint), r)
          : typeErrorAnswer(b, instr, "Date.prototype[Symbol.toPrimitive] called on non-object", r),
      receiverKinds(b, receiver, detached),
      CARRIER,
    );

/** Whether `value` is the string `text`, into the Boolean `result`. */
function isText(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, text: string, result: IrValueId): IrInstr[] {
  const [string, expected] = [b.fresh(), b.fresh()];
  return [
    b.text(text, string),
    carried(string, expected),
    b.intrinsic(instr, "js.value.strict_eq", [value, expected], result),
  ];
}

const dateToPrimitive: Algorithm = (b, call, result) => {
  const { instr } = call;
  const hint = operand(b, instr, call.args[0]);
  const is =
    (text: string): Arm =>
    (r) =>
      isText(b, instr, hint.value, text, r);
  const textual = b.disjunction([is("default"), is("string")]);
  const numeric = b.fresh();
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, "Invalid hint", r);
  // "order" is the "number" hint whose primitive a conversion does not go on to make a number.
  const other: Arm = (r) => [
    ...is("number")(numeric),
    b.branch(numeric, convertThis(b, call, "order"), invalid, r, CARRIER),
  ];
  return [
    ...hint.instrs,
    ...textual.instrs,
    b.branch(textual.cond, convertThis(b, call, "string"), other, result, CARRIER),
  ];
};

const symbolToPrimitive: Algorithm = (b, { instr, receiver, detached }, result) =>
  thisFamilyValue(b, instr, "symbol", "[Symbol.toPrimitive]", receiver, receiverKinds(b, receiver, detached), result);

/** The calls a program can make of the methods its realm holds. */
export function toPrimitiveRungs(program: LegalizationProgram) {
  if (!holdsToPrimitiveMethods(program.objects)) return [];
  return [
    ...(holdsFamily(program, "date") ? [identityRung(DATE_TO_PRIMITIVE_ID, dateToPrimitive, {})] : []),
    ...(holdsFamily(program, "symbol") ? [identityRung(SYMBOL_TO_PRIMITIVE_ID, symbolToPrimitive, {})] : []),
  ];
}
