// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { literalPattern, type NativeRegExpLiteralProgram } from "../../../runtime/contracts/regexp-bytecode.js";
import { buildDirectMatcherDispatch } from "../../../runtime/wasmgc/values/regexp-direct/dispatch-body.js";
import { buildDirectMatcherBody } from "../../../runtime/wasmgc/values/regexp-direct/matcher-body.js";
import { buildGrowStackBody } from "../../../runtime/wasmgc/values/regexp-direct/matcher-frame.js";
import { directPatternSteps } from "../../../runtime/wasmgc/values/regexp-direct/program-flow.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";

const I32: ValType = { kind: "i32" };

/** (#8988) A search function for each literal whose pattern can have one, and the backtrack stack they share. */
export function reserveDirectRegExpMatchers(
  tx: PhysicalModuleReservations,
  key: string,
  types: { readonly words: TypeReservation; readonly stringData: TypeReservation },
  literals: readonly NativeRegExpLiteralProgram[],
) {
  const [words, units] = [types.words.typeIndex, types.stringData.typeIndex];
  const signature = {
    params: [{ kind: "ref", typeIdx: units } as const, I32, I32, I32, I32, { kind: "ref", typeIdx: words } as const],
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
        search: tx.reserveFunction(`${key}:${JSON.stringify(literalPattern(literal))}`, name, signature),
      },
    ];
  });
  if (matchers.length === 0) return undefined;
  const stack = tx.reserveGlobal(key + ":stack", "__regex_ways", { kind: "ref_null", typeIdx: words }, true);
  const growStack = tx.reserveFunction(key + ":grow-stack", "__regex_grow_ways", { params: [], results: [] });

  return Object.freeze({
    /** The head of `__regex_search`, which hands a program that names one of them to it. */
    dispatch: buildDirectMatcherDispatch(words, new Map(matchers.map(({ number, search }) => [number, search.handle]))),
    globals: [stack],
    functions: [growStack, ...matchers.map(({ search }) => search)],
    fill(stepCapThrow: readonly NeutralInstr[]): void {
      const stackGlobal = tx.physicalIndex(stack);
      tx.fillGlobal(stack, [{ op: "object.null", type: words }]);
      tx.fillFunction(growStack, buildGrowStackBody({ words, stack: stackGlobal }));
      const operands = {
        words,
        units,
        stack: stackGlobal,
        growStack: growStack.handle,
        stepCapThrow: [...stepCapThrow],
      };
      for (const { steps, nGroups, nScratch, search } of matchers)
        tx.fillFunction(search, buildDirectMatcherBody(steps, 2 * nGroups, 2 * nGroups + nScratch, operands));
    },
  });
}
