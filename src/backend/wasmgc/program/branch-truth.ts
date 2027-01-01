// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { escaped } from "../../../wasm/model/branch-targets.js";
import { atPosition, SOURCE_POS } from "../../../wasm/model/instructions.js";
import type { InvocationContextSlots } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { STABLE_FUNC_BASE } from "../../../wasm/physical/function-handles.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

type Join = Extract<NeutralInstr, { op: "if" }> & { else: NeutralInstr[] };

export function carrierJoin(op?: NeutralInstr): op is Join {
  return op?.op === "if" && op.blockType.kind === "val" && op.blockType.type.kind === "anyref" && !!op.else;
}

export function reloadedLocal(set?: NeutralInstr, get?: NeutralInstr) {
  return set?.op === "local.set" && get?.op === "local.get" && set.index === get.index ? set : undefined;
}

/** A conditional returning its tested local on one arm, with no intervening code.
 * Store the actual value at each normal exit. An exception in the other arm
 * still happens before the store, and no branch may jump past that store. */
function shortCircuit(out: NeutralInstr[], test: NeutralInstr, checks: (op?: NeutralInstr) => boolean): boolean {
  const store = reloadedLocal(out.at(-2), out.at(-1));
  const branch = out.at(-3);
  if (!store || !carrierJoin(branch)) return false;
  const before = reloadedLocal(out.at(-5), out.at(-4)) ? -6 : -4;
  const local = out.at(before - 1);
  if (local?.op !== "local.get" || !checks(out.at(before))) return false;

  const unchanged = (body: NeutralInstr[]) =>
    body.length === 1 && body[0]?.op === "local.get" && body[0].index === local.index;
  const yes = unchanged(branch.then);
  const no = unchanged(branch.else);
  if ((!yes && !no) || escaped(branch.then) || escaped(branch.else)) return false;
  const exit = (body: NeutralInstr[], reuse: boolean, bit: number): NeutralInstr[] =>
    reuse
      ? [...body, store, atPosition<NeutralInstr>({ op: "i32.const", value: bit }, test[SOURCE_POS])]
      : [...body, { ...store, op: "local.tee" }, test];
  out.length -= 3;
  out.push({
    ...branch,
    blockType: { kind: "val", type: { kind: "i32" } },
    then: exit(branch.then, yes, 1),
    else: exit(branch.else, no, 0),
  });
  return true;
}

/** Compare physical indices directly. A rewritten prefix can already call
 * a literal helper which is not yet in the input table. Only reserved
 * handles need resolution against the input module. */
export function booleanTests(
  mod: PhysicalModuleStorage<NeutralInstr>,
  helpers: NonNullable<InvocationContextSlots["booleanDemand"]>,
) {
  const match = (target: number) => (op?: NeutralInstr) =>
    op?.op === "call" &&
    (op.funcIdx < STABLE_FUNC_BASE ? op.funcIdx : physicalFunctionIndex(mod, op.funcIdx)) === target;
  const check = physicalFunctionIndex(mod, helpers.check);
  const checks = match(check);
  const boxes = match(physicalFunctionIndex(mod, helpers.box));
  const checkUse: NeutralInstr = { op: "call", funcIdx: helpers.check };
  function demand(out: NeutralInstr[], op: NeutralInstr = checkUse) {
    const boxed = out.at(-1);
    if (!boxed || !boxes(boxed)) out.push(op);
    else {
      out.pop();
      // The input can be any i32. ToBoolean must normalize it to 0 or 1.
      for (const { [SOURCE_POS]: position } of [boxed, op])
        out.push(atPosition<NeutralInstr>({ op: "i32.eqz" }, position));
    }
  }
  function fuse(op: NeutralInstr, out: NeutralInstr[]) {
    if (!checks(op)) return false;
    if (!boxes(out.at(-1))) return shortCircuit(out, op, checks);
    demand(out, op);
    return true;
  }
  return { check, checks, boxes, demand, fuse };
}
