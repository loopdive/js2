// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mayNeedLinearSearch } from "../../../runtime/contracts/regexp-step-bound.js";
import { c, ret } from "../../../runtime/wasmgc/values/regexp-pattern-compiler/dsl.js";
import { REGEXP_RUN_BUDGET_EXHAUSTED } from "../../../runtime/wasmgc/values/regexp-vm-bodies.js";
import { literalPattern, type NativeRegExpLiteralProgram } from "../../../runtime/contracts/regexp-bytecode.js";
import {
  buildDirectMatcherDispatch,
  buildLinearResumeBody,
} from "../../../runtime/wasmgc/values/regexp-direct/dispatch-body.js";
import { buildDirectMatcherBody } from "../../../runtime/wasmgc/values/regexp-direct/matcher-body.js";
import { buildGrowStackBody } from "../../../runtime/wasmgc/values/regexp-direct/matcher-frame.js";
import { directPatternSteps } from "../../../runtime/wasmgc/values/regexp-direct/program-flow.js";
import type { FuncHandle, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";

const I32: ValType = { kind: "i32" };
const ref = (typeIdx: TypeHandle): ValType => ({ kind: "ref", typeIdx });

/**
 * (#8988) A search function for each literal whose pattern can have one, and the backtrack stack they share. One that may
 * run out of steps (#9140) leaves the rest to `linearSearch`.
 */
export function reserveDirectRegExpMatchers(
  tx: PhysicalModuleReservations,
  key: string,
  types: { readonly words: TypeReservation; readonly stringData: TypeReservation },
  literals: readonly NativeRegExpLiteralProgram[],
  linearSearch: { readonly handle: FuncHandle } | undefined,
) {
  const [words, units] = [types.words.typeIndex, types.stringData.typeIndex];
  const signature = {
    params: [ref(units), I32, I32, I32, I32, ref(words)],
    results: [I32],
  };
  const matchers = literals.flatMap((literal, number) => {
    const steps = directPatternSteps(literal);
    if (!steps) return [];
    const { nGroups, nScratch } = literal;
    const name = `__regex_search_${number}`;
    return [
      {
        number,
        steps,
        nGroups,
        nScratch,
        mayGiveUp: linearSearch !== undefined && mayNeedLinearSearch(literal),
        search: tx.reserveFunction(`${key}:${JSON.stringify(literalPattern(literal))}`, name, signature),
      },
    ];
  });
  if (matchers.length === 0) return undefined;
  const stack = tx.reserveGlobal(key + ":stack", "__regex_ways", { kind: "ref_null", typeIdx: words }, true);
  const growStack = tx.reserveFunction(key + ":grow-stack", "__regex_grow_ways", { params: [], results: [] });

  const resume = matchers.some(({ mayGiveUp }) => mayGiveUp)
    ? tx.reserveFunction(key + ":resume", "__regex_resume_linear", {
        params: [ref(words), ref(words), I32, ref(units), I32, I32, I32, I32, ref(words)],
        results: [I32],
      })
    : undefined;

  return Object.freeze({
    /** The head of `__regex_search`, which hands a program that names one of them to it. */
    dispatch: buildDirectMatcherDispatch(
      words,
      matchers.map((matcher) => ({ ...matcher, search: matcher.search.handle })),
      resume?.handle,
    ),
    globals: [stack],
    functions: [growStack, ...matchers.map(({ search }) => search), ...(resume ? [resume] : [])],
    fill(stepCapThrow: readonly NeutralInstr[]): void {
      const stackGlobal = tx.physicalIndex(stack);
      tx.fillGlobal(stack, [{ op: "object.null", type: words }]);
      tx.fillFunction(growStack, buildGrowStackBody({ words, stack: stackGlobal }));
      const operands = {
        words,
        units,
        stack: stackGlobal,
        growStack: growStack.handle,
      };
      for (const { steps, nGroups, nScratch, search, mayGiveUp } of matchers) {
        const outOfSteps = mayGiveUp ? ret(c(REGEXP_RUN_BUDGET_EXHAUSTED)) : [...stepCapThrow];
        tx.fillFunction(search, buildDirectMatcherBody(steps, 2 * nGroups + nScratch, { ...operands, outOfSteps }));
      }
      if (resume && linearSearch) tx.fillFunction(resume, buildLinearResumeBody(words, linearSearch.handle));
    },
  });
}
