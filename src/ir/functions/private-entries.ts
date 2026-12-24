// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions js2 has for the code around a program (the Test262 host, js2's part of Node), each under a name no
 * program binds. A call of one is a helper call of the same name, which the dynamic-value legalization writes.
 */
import { hasSpreadArgument } from "./counted-arguments.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrType, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { demoteToLegacy } from "../outcomes.js";
import { DETACH_ARRAY_BUFFER_ENTRY } from "../program/dynamic-buffer.js";
import { HAS_SLOT_ENTRY, SLOT_ENTRY, slotHelper } from "../program/dynamic-internal-slots.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { ts } from "../../ts-api.js";

/** An argument as a carrier. */
type Operand = (argument: ts.Expression) => IrValueId;
type Entry = (expr: ts.CallExpression, builder: IrFunctionBuilder, operand: Operand) => IrValueId;

const refuse = (text: string): never => demoteToLegacy("call-resolution-unsupported", text);

/** (#8168) DetachArrayBuffer of the argument (`dynamic-buffer.ts`); it answers `undefined`. */
const detachArrayBuffer: Entry = ({ arguments: args }, builder, operand) => {
  const [buffer = builder.emitDynUndefined()] = args.map(operand);
  builder.emitCall(irRuntimeFuncRef(DETACH_ARRAY_BUFFER_ENTRY), [buffer], null);
  return builder.emitDynUndefined(JS_TAG_IDS.Undefined);
};

/** (#8987) An internal slot of the first argument, which the second, a literal, names (`dynamic-internal-slots.ts`). */
const internalSlot =
  (entry: typeof HAS_SLOT_ENTRY | typeof SLOT_ENTRY): Entry =>
  ({ arguments: [value, slot, ...rest] }, builder, operand) => {
    const helper = slot && ts.isStringLiteral(slot) ? slotHelper(entry, slot.text) : undefined;
    if (!value || helper === undefined || rest.length > 0)
      return refuse(`${entry} takes a value and the literal name of an internal slot`);
    const answer = (type: IrType) => builder.emitCall(irRuntimeFuncRef(helper), [operand(value)], type)!;
    if (entry === SLOT_ENTRY) return answer(irDynamic());
    return builder.emitBox(answer(irBool()), irDynamic(JS_TAG_IDS.Boolean));
  };

const ENTRIES: ReadonlyMap<string, Entry> = new Map([
  [DETACH_ARRAY_BUFFER_ENTRY, detachArrayBuffer],
  [HAS_SLOT_ENTRY, internalSlot(HAS_SLOT_ENTRY)],
  [SLOT_ENTRY, internalSlot(SLOT_ENTRY)],
]);

/** The lowering of a call of `callee`, if that names one of js2's functions and `isUnbound` in the program. */
export function privateEntry(callee: ts.Identifier, isUnbound: (name: ts.Identifier) => boolean): Entry | undefined {
  const entry = ENTRIES.get(callee.text);
  if (entry === undefined || !isUnbound(callee)) return undefined;
  return (expr, builder, operand) => {
    if (expr.questionDotToken || hasSpreadArgument(expr)) return refuse(`optional or spread call of ${callee.text}`);
    return entry(expr, builder, operand);
  };
}
