// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import type { IrFunction } from "../core/nodes.js";

/**
 * `answer`, computed once for each function (#9820). A pass that changes a function answers a new one, so a function
 * that is still the same object has the same answer. Nobody may write to an answer: the next one who asks gets it too.
 */
export function rememberedByFunction<Answer>(answer: (fn: IrFunction) => Answer): (fn: IrFunction) => Answer {
  const known = new WeakMap<IrFunction, { readonly answer: Answer; readonly parts?: readonly object[] }>();
  return (fn) => {
    const parts = preparedValidationEnabled() ? partsOf(fn) : undefined;
    let remembered = known.get(fn);
    if (!remembered) known.set(fn, (remembered = { answer: answer(fn), parts }));
    else if (parts && remembered.parts && !areSame(parts, remembered.parts))
      throw new Error(`function answers: ${fn.name} changed in place`);
    return remembered.answer;
  };
}

/** The instructions of `fn` in program order, and the ends of its blocks. */
function partsOf(fn: IrFunction): readonly object[] {
  const parts: object[] = fn.blocks.map(({ terminator }) => terminator);
  forEachBodyInstruction(fn, (instr) => parts.push(instr));
  return parts;
}

const areSame = (parts: readonly object[], others: readonly object[]): boolean =>
  parts.length === others.length && parts.every((part, index) => part === others[index]);
