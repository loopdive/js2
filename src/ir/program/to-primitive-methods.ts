// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8903) The two built-in `@@toPrimitive` methods, which a program that reads the key by name holds
 * (`SPELLED_SYMBOL_KEYED_VALUES`): Date.prototype's (§21.4.4.45) and Symbol.prototype's (§20.4.3.5).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { thisFamilyValue } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { toPrimitiveVariant, type ToPrimitiveHint } from "./to-primitive-variants.js";

/** The order of the conversion methods each hint asks for; `order` reads a function's source text as text. */
const HINTS: readonly (readonly [string, ToPrimitiveHint])[] = [
  ["default", "string"],
  ["string", "string"],
  ["number", "order"],
];

/** OrdinaryToPrimitive of an object receiver in the order the hint names; no other hint and no other receiver. */
export function dateToPrimitive(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, detached } = call;
  const asked = operand(b, instr, call.args[0]);
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, "Invalid hint", r);
  const converted = HINTS.reduceRight<(kind: Parameters<typeof toPrimitiveVariant>[0]) => Arm>(
    (otherwise, [name, hint]) =>
      (kind) =>
      (r) => {
        const [text, literal, same] = [b.fresh(), b.fresh(), b.fresh()];
        return [
          b.text(name, text),
          carried(text, literal),
          b.intrinsic(instr, "js.value.strict_eq", [asked.value, literal], same),
          b.branch(
            same,
            (s) => b.ordinaryPrimitive(instr, receiver, toPrimitiveVariant(kind, hint), s),
            otherwise(kind),
            r,
            CARRIER,
          ),
        ];
      },
    () => invalid,
  );
  const noObject: Arm = (r) =>
    typeErrorAnswer(b, instr, "Date.prototype[Symbol.toPrimitive] called on a value that is no object", r);
  return [
    ...asked.instrs,
    ...b.kindChain(
      instr,
      receiver,
      result,
      (kind, r) => (IS_OBJECT[kind] ? converted(kind)(r) : noObject(r)),
      receiverKinds(b, receiver, detached),
      CARRIER,
    ),
  ];
}

/** thisSymbolValue, whatever the hint. */
export function symbolToPrimitive(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, detached } = call;
  const kinds = receiverKinds(b, receiver, detached);
  return thisFamilyValue(b, instr, "symbol", "[Symbol.toPrimitive]", receiver, kinds, result);
}
