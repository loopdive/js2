// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** The clause of each test value from `min` on, null for a value without one. */
export interface SwitchTable {
  readonly min: number;
  readonly clauses: readonly (number | null)[];
}

const [I32_MIN, I32_MAX] = [-0x80000000, 0x7fffffff];
/** A switch whose tests all lie within this span is one table. */
export const ONE_TABLE = 128;
/** In a wider switch, tests no further apart share a table, and a table with fewer tests is not worth its jump. */
const LARGEST_GAP = 32;
const FEWEST_TESTS = 4;

const isI32 = (test: number): boolean => Number.isInteger(test) && test >= I32_MIN && test <= I32_MAX;

/** The first clause of each test that an i32 can equal, by ascending tests. */
function i32Clauses(tests: readonly (number | null)[]): [test: number, clause: number][] {
  const clauses = new Map<number, number>();
  for (const [clause, test] of tests.entries())
    if (test !== null && isI32(test) && !clauses.has(test)) clauses.set(test, clause);
  return [...clauses].sort(([a], [b]) => a - b);
}

/**
 * The tables that select the clause of an i32, in the order to ask them: a table with one entry is one comparison. Null
 * in `tests` is the default clause.
 */
export function i32SwitchTables(tests: readonly (number | null)[]): SwitchTable[] {
  const clauses = i32Clauses(tests);
  if (clauses.length === 0) return [];
  const single = clauses.at(-1)![0] - clauses[0]![0] < ONE_TABLE;
  const runs: (typeof clauses)[] = [];
  for (const entry of clauses) {
    const run = runs.at(-1);
    if (run && (single || entry[0] - run.at(-1)![0] <= LARGEST_GAP)) run.push(entry);
    else runs.push([entry]);
  }
  const worthATable = (run: typeof clauses) => single || run.length >= FEWEST_TESTS;
  return runs
    .flatMap((run) => (worthATable(run) ? [run] : run.map((entry) => [entry])))
    .sort((a, b) => b.length - a.length)
    .map((run) => {
      const min = run[0]![0];
      const row: (number | null)[] = Array(run.at(-1)![0] - min + 1).fill(null);
      for (const [test, clause] of run) row[test - min] = clause;
      return { min, clauses: row };
    });
}

/** An i32 that no test equals. Null where a switch over any number cannot ask an i32, or has one test only. */
export function unmatchedI32(tests: readonly (number | null)[]): number | null {
  const values = new Set(tests.filter((test) => test !== null));
  if (values.size < 2 || ![...values].every(isI32)) return null;
  let free = Math.min(...values) - 1;
  while (free < I32_MIN || values.has(free)) free++;
  return free;
}
