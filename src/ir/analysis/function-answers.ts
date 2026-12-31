// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import type { IrFunction } from "../core/nodes.js";

/** How many functions may have answers before `forgetManyAnswers` drops them. */
const MANY = 2_000;

/** What is known of each function, by who keeps it: one table, so that all of it can go at once. */
let known = new WeakMap<IrFunction, Map<object, unknown>>();
let functions = 0;

/**
 * (#10711) A function that stays has its answers for as long, and those of a large program are larger than the program.
 * Whoever goes over all functions calls this between two of them, where nobody holds an answer that `onPacked` could
 * change. An answer that is asked for again is computed again.
 */
export function forgetManyAnswers(): void {
  if (functions < MANY) return;
  known = new WeakMap();
  functions = 0;
}

/** One answer for each function, which `forgetManyAnswers` may drop. */
export class ByFunction<Answer> {
  get(fn: IrFunction): Answer | undefined {
    return known.get(fn)?.get(this) as Answer | undefined;
  }

  set(fn: IrFunction, answer: Answer): void {
    let answers = known.get(fn);
    if (!answers) {
      known.set(fn, (answers = new Map()));
      functions++;
    }
    answers.set(this, answer);
  }

  forget(fn: IrFunction): void {
    known.get(fn)?.delete(this);
  }
}

/**
 * What is known of a function that nobody changes any more. While the compiler checks itself, `get` throws for a
 * function that was changed in place.
 */
export class KnownByFunction<Known> {
  readonly #entries = new ByFunction<{ readonly known: Known; readonly parts?: readonly object[] }>();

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
    this.#entries.forget(fn);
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
