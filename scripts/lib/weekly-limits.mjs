// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { LAYERS } from "./layer-budget.mjs";

// A weekly review can bank reductions. Neither an issue grant nor a concurrent
// review based on an older main may undo them.
export function weeklyLimits(text, previous) {
  const limits = JSON.parse(text);
  const base = previous === undefined ? limits : JSON.parse(previous);
  for (const { id } of LAYERS) {
    if (![limits[id], base[id]].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error(`Missing or invalid weekly limit for ${id}`);
    }
    if (limits[id] > base[id]) throw new Error(`Cannot raise weekly limit for ${id} from ${base[id]} to ${limits[id]}`);
  }
  return limits;
}

/** Inherited excess must remain visible in audits, but can be paid down in stages. */
export function weeklyExcess(limits, sizes, growth) {
  const errors = [];
  for (const { id } of LAYERS) {
    const { code } = sizes.get(id);
    if (code > limits[id] && (!growth || growth.get(id).lines > 0)) {
      errors.push(
        `${id}: ${code} > ${limits[id]} weekly code lines (+${code - limits[id]}). A grant cannot raise this limit.`,
      );
    }
  }
  return errors;
}
