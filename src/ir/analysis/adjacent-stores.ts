// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import type { IrFunction, IrInstr } from "../core/nodes.js";

/**
 * (#9375) After whole-program cleanup, unused bodies often have no instructions and
 * module initializers often have only constant stores. In either case no instruction
 * can move across an effect: every definition is pure and its sole use follows it.
 * Dense IDs let the emitter find definition v at instruction 2*v without a row index.
 * Keep the full schedule and mutation checks when validating prepared IR.
 */
export function adjacentStores(func: IrFunction): readonly IrInstr[] | undefined {
  return preparedValidationEnabled() ? undefined : constantStoreBody(func);
}

/** The optimizer needs the same proof with validation on and off. */
export function constantStoreBody(func: IrFunction): readonly IrInstr[] | undefined {
  if (func.blocks.length !== 1) return;
  const { blockArgs, blockArgTypes, instrs, terminator } = func.blocks[0]!;
  if (
    blockArgs.length ||
    blockArgTypes.length ||
    func.slots?.length ||
    func.asyncPlan ||
    ("asyncRuntime" in func && func.asyncRuntime) ||
    func.closureSubtype ||
    func.properTail ||
    (func.funcKind && func.funcKind !== "regular")
  )
    return;
  if (!instrs.length && terminator.kind === "unreachable") return instrs;
  if (terminator.kind !== "return" || terminator.values.length || func.resultTypes.length) return;
  if (instrs.length && (func.params.length || instrs.length / 2 > func.valueCount)) return;
  for (let i = 0; i < instrs.length; i += 2) {
    const def = instrs[i]!;
    const store = instrs[i + 1];
    if (
      def.kind !== "const" ||
      def.result !== i / 2 ||
      (def.value.kind !== "i32" && def.value.kind !== "f64") ||
      def.resultType?.kind !== "val" ||
      def.resultType.val.kind !== def.value.kind ||
      store?.kind !== "global.set" ||
      store.value !== def.result ||
      store.result !== null ||
      store.resultType !== null ||
      store.target.binding.kind !== "source"
    )
      return;
  }
  return instrs;
}
