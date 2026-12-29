// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10366) A straight-line body may initialize unused locals, move the
 * input between slots and carriers, and join it to the empty string. */
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { immutableConcat, intrinsicInput, isDirectUnitCall, isPlainCarrier } from "../core/node-questions.js";
import { assigningArms } from "../core/statements.js";
import type { IrUnitId } from "../identity.js";
import type { IrFunction, IrInstr, IrInstrCall, IrInstrIf, IrValueId } from "../nodes.js";
import { NewValues } from "./new-values.js";
import { projectConversion } from "./project-conversion.js";
import { rewriteBlocks } from "./rewriting.js";
import { plainSlotsToValues } from "./slots-to-values.js";

type Text = "empty" | "input" | undefined;

export function returnsInputString(fn: IrFunction): boolean {
  const block = fn.blocks[0]!;
  if (fn.blocks.length !== 1 || block.terminator.kind !== "return" || block.terminator.values.length !== 1)
    return false;
  const values = new Map<IrValueId, Text>([[fn.params[0]!.value, "input"]]);
  const slots = new Map<number, Text>();
  for (const op of block.instrs) {
    switch (op.kind) {
      case "const":
        break;
      case "string.const":
        if (!op.message && op.value === "") values.set(op.result!, "empty");
        break;
      case "slot.write":
        slots.set(op.slotIndex, values.get(op.value));
        break;
      case "slot.read":
        values.set(op.result!, slots.get(op.slotIndex));
        break;
      case "coerce.to_externref":
        values.set(op.result!, values.get(op.value));
        break;
      case "intrinsic": {
        if (op.provider) return false;
        if (op.id === "js.value.undefined") break;
        if (op.id !== "js.value.as_string") return false;
        const text = values.get(op.args[0]!);
        if (!text) return false;
        values.set(op.result!, text);
        break;
      }
      case "string.concat": {
        const left = values.get(op.lhs),
          right = values.get(op.rhs);
        if (!immutableConcat(op) || !left || !right || (left !== "empty" && right !== "empty")) return false;
        values.set(op.result!, left === "empty" ? right : left);
        break;
      }
      default:
        return false;
    }
  }
  return values.get(block.terminator.values[0]!) === "input";
}

/** A proven unary string identity. Keep the original call and its allocation
 * site on the miss. Both arms use the same already evaluated argument. */
export function guardedStringCall(call: IrInstrCall, fresh: NewValues, out: IrInstr[], proven?: IrValueId) {
  const input = call.args[0]!;
  const cond = proven ?? fresh.intrinsic("js.value.is_string", input, call, out);
  const then: IrInstr[] = [];
  const thenValue =
    call.resultType?.kind === "string" ? fresh.intrinsic("js.value.as_string", input, call, then) : input;
  const elseValue = fresh.next();
  const guard: IrInstrIf = {
    kind: "if",
    cond,
    then,
    thenValue,
    else: [{ ...call, result: elseValue }],
    elseValue,
    result: call.result,
    resultType: call.resultType,
    site: call.site,
  };
  out.push(guard);
  return guard;
}

/** String values may be nullable. Ordinary boxes preserve that fact. */
export function textSource(value: IrValueId, defs: IrDefinitions) {
  let op = defs.get(value);
  while (op?.kind === "coerce.to_externref" && !op.frameView && isPlainCarrier(op.resultType)) op = defs.get(op.value);
  return op?.resultType?.kind === "string";
}

/** (#10435) The index can be out of range. A truthy choice of strings
 * and missing values must be a string, but only inside the successful arm.
 * Reuse that arm's condition so constant folding also retires the miss. */
function stringConditions(fn: IrFunction) {
  const defs = definitionsOf(fn);
  const optional = new Set(fn.params.map((p) => p.value));
  const isOptional = (v: IrValueId) => optional.has(v) || textSource(v, defs);
  const conditions = new Map<IrValueId, IrValueId>();
  for (const [value, i] of defs) {
    if (i.kind === "intrinsic" && !i.provider && i.id === "js.value.undefined") optional.add(value);
    if (i.kind !== "if") continue;
    if (isOptional(i.thenValue) && isOptional(i.elseValue)) optional.add(value);
    const input = intrinsicInput(defs.get(i.cond), "js.value.to_boolean");
    if (input === undefined || !isOptional(input)) continue;
    for (const op of i.then)
      if (op.kind === "call" && op.result !== null && op.args[0] === input) conditions.set(op.result, i.cond);
  }
  return conditions;
}

/** (#10374) Inline just the string case after fixing the argument count.
 * Earlier expansion could push the body over the scalarization budget. */
export function withStringGuards(original: IrFunction, identities: ReadonlySet<IrUnitId>, allText = false) {
  // An assignment in a short-circuit test can supply the argument through a local.
  const fn = plainSlotsToValues(original, true);
  const fresh = new NewValues(fn.valueCount);
  const conditions = allText ? stringConditions(fn) : undefined;
  let guard: IrInstrIf | undefined;
  const blocks = rewriteBlocks(fn, (i, out) => {
    if (
      isDirectUnitCall(i) &&
      identities.has(i.target.binding.unitId) &&
      i.args.length === 1 &&
      i.result !== null &&
      (i.resultType?.kind === "string" || isPlainCarrier(i.resultType))
    )
      guard = guardedStringCall(i, fresh, out, conditions?.get(i.result));
    else if (
      i.kind === "slot.write" &&
      i.alloc === undefined &&
      guard &&
      out.at(-1) === guard &&
      i.value === guard.result &&
      isPlainCarrier(guard.resultType)
    ) {
      // For x && (t = f(x)), keep the assignment on each path. The hit can
      // now reuse the truth of x, while the miss still tests the call result.
      out[out.length - 1] = {
        ...guard,
        ...assigningArms(guard, i.slotIndex, i.site),
      };
    } else out.push(i);
  });
  return blocks === fn.blocks
    ? original
    : projectConversion({ ...fn, blocks, valueCount: fresh.valueCount }, "js.value.to_boolean", true);
}
