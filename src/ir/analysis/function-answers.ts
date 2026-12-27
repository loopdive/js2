// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import type { IrFunction } from "../core/nodes.js";

/**
 * What is known of a function that nobody changes any more. While the compiler checks itself, `get` throws for a
 * function that was changed in place.
 */
export class KnownByFunction<Known> {
  readonly #entries = new WeakMap<IrFunction, { readonly known: Known; readonly parts?: readonly object[] }>();

  get(fn: IrFunction): { readonly known: Known } | undefined {
    const entry = this.#entries.get(fn);
    if (entry?.parts && preparedValidationEnabled() && !areSame(partsOf(fn), entry.parts))
      throw new Error(`function answers: ${fn.name} changed in place`);
    return entry;
  }

  set(fn: IrFunction, known: Known): { readonly known: Known } {
    const entry = { known, parts: preparedValidationEnabled() ? partsOf(fn) : undefined };
    this.#entries.set(fn, entry);
    return entry;
  }

  forget(fn: IrFunction): void {
    this.#entries.delete(fn);
  }
}

/**
 * `answer`, computed once for each function (#9820). A pass that changes a function answers a new one, so a function
 * that is still the same object has the same answer. Nobody may write to an answer: the next one who asks gets it too.
 */
export function rememberedByFunction<Answer>(answer: (fn: IrFunction) => Answer): (fn: IrFunction) => Answer {
  const answers = new KnownByFunction<Answer>();
  return (fn) => (answers.get(fn) ?? answers.set(fn, answer(fn))).known;
}

/** The instructions of `fn` in program order, and the ends of its blocks. */
function partsOf(fn: IrFunction): readonly object[] {
  const parts: object[] = fn.blocks.map(({ terminator }) => terminator);
  forEachBodyInstruction(fn, (instr) => parts.push(instr));
  return parts;
}

const areSame = (parts: readonly object[], others: readonly object[]): boolean =>
  parts.length === others.length && parts.every((part, index) => part === others[index]);
