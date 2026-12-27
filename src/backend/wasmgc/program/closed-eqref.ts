// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { closedScalarInterface } from "./closed-projection.js";
import { retypeCode, retypeDefinition, TYPED_BLOCKS } from "./retype-module.js";
import { keepsTypeIdentities } from "./type-identities.js";
import { seek } from "../../../wasm/physical/code-columns.js";

const REPLACED = seek([
  ...TYPED_BLOCKS,
  "object.is",
  "object.as",
  "object.null",
  "value.to_object",
  "value.from_object",
  "value.null",
]);

const EQ: ValType = { kind: "eqref" };
const carrier = (heap: number) => heap === COMPARABLE_OBJECT || heap === ANY_OBJECT;

/** The operands and the comparison of `value is comparable or null ? value === other : ...`, whose test always holds.
 * Only a straight line is inlined, so no branch loses its target, and the consumed load has no effect. */
function certainComparison(op: NeutralInstr, out: readonly NeutralInstr[]): NeutralInstr[] | undefined {
  const test = out.at(-1);
  if (
    op.op !== "if" ||
    op.blockType.kind !== "val" ||
    op.blockType.type.kind !== "i32" ||
    test?.op !== "object.is" ||
    !test.nullable ||
    !carrier(test.type) ||
    out.at(-2)?.op !== "local.get"
  )
    return;
  const [left, right, same, more] = op.then;
  return left?.op === "local.get" && right?.op === "local.get" && same?.op === "object.same" && !more
    ? op.then
    : undefined;
}

/**
 * Type every JavaScript value of a closed module `eqref` instead of `anyref`, and drop the tests that then always hold.
 * (#8871) The general GC hierarchy can only receive the module's own structs, arrays and i31s, or null. Function and
 * exception references are disjoint, and the extern conversion would be the only way to manufacture another anyref. An
 * engine cannot tell from `anyref`, so each `ref.test` of a type with subtypes first asked whether the reference is a
 * Wasm object at all. The passes before this one recognize the carrier by its kind `anyref`.
 */
export function projectClosedEqref<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M {
  const boundary = closedScalarInterface(mod);
  if (!boundary) return mod;
  let eligible = true;
  let changed = false;
  function value(t: ValType): ValType {
    if (
      t.kind === "externref" ||
      t.kind === "ref_extern" ||
      ((t.kind === "ref" || t.kind === "ref_null") && t.typeIdx < 0)
    )
      eligible = false;
    if (t.kind !== "anyref") return t;
    changed = true;
    return EQ;
  }

  const types = mod.types.map((type) => retypeDefinition(type, value));
  if (!eligible) return mod;
  const code = retypeCode(mod, value, REPLACED, (op, out) => {
    const comparison = certainComparison(op, out);
    if (comparison) out.splice(-2, 2, ...comparison);
    else if (op.op === "object.is" && !op.nullable && carrier(op.type))
      out.push({ op: "object.is_null" }, { op: "i32.eqz" });
    else if (op.op === "object.as" && carrier(op.type)) {
      if (!op.nullable) out.push({ op: "object.non_null" });
    } else if (op.op === "object.null" && (op.type ?? ANY_OBJECT) === ANY_OBJECT)
      out.push({ op: "object.null", type: COMPARABLE_OBJECT });
    else {
      if (op.op === "value.to_object" || op.op === "value.from_object" || op.op === "value.null") eligible = false;
      out.push(op);
      return;
    }
    changed = true;
  });
  if (!eligible || !changed || !keepsTypeIdentities(mod, types, boundary.publicTypes)) return mod;
  return { ...mod, types, ...code };
}
