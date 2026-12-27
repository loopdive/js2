// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9322) The speed guard stops a merge that makes Octane or Acorn much slower, and no other.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  allowedPrograms,
  judge,
  LIMIT,
  MAX_ROUNDS,
  measureRounds,
  MIN_ROUNDS,
  report,
  slowdown,
} from "../benchmarks/speed-guard/verdict.mjs";

type Round = [base: number, head: number];

/** Measures the given rounds, and the last one again when they run out. */
const replay = (rounds: Round[]) => measureRounds(async (round: number) => rounds[Math.min(round, rounds.length - 1)]!);

const NOBODY = new Set<string>();

describe("#9322 the verdict on one program", () => {
  it("clears unchanged speed after the fewest rounds", async () => {
    const rounds = await replay([[10, 10.4]]);
    expect(rounds).toHaveLength(MIN_ROUNDS);
    expect(judge({ name: "richards", rounds }, NOBODY)).toBe("timed");
  });

  it("stops a real slowdown, also when one round hides it", async () => {
    const hidden = await replay([
      [15, 14],
      [10, 14],
    ]);
    expect(hidden).toHaveLength(MAX_ROUNDS);
    expect(slowdown(hidden)).toBeCloseTo(1.4);
    expect(judge({ name: "richards", rounds: hidden }, NOBODY)).toBe("regressed");
  });

  it("does not blame a PR for slow processes: one fast round clears it", async () => {
    const rounds = await replay([
      [10, 15],
      [10, 15],
      [10, 15],
      [10, 10],
    ]);
    expect(rounds).toHaveLength(4);
    expect(judge({ name: "richards", rounds }, NOBODY)).toBe("timed");
  });

  it("distinguishes a broken head from an unchanged binary", () => {
    expect(judge({ name: "crypto", broken: "does not compile" }, NOBODY)).toBe("broken");
    expect(judge({ name: "crypto", identical: true }, NOBODY)).toBe("identical");
  });
});

it("#9322 a loss is accepted by name and only with a reason", () => {
  const allowed = allowedPrograms(["richards # 2026-12-25: exact dates cost this", "crypto", "splay #"]);
  expect([...allowed]).toEqual(["richards"]);
  const rounds = Array<Round>(MAX_ROUNDS).fill([1, LIMIT * 2]);
  expect(judge({ name: "richards", rounds }, allowed)).toBe("allowed");
  expect(judge({ name: "crypto", rounds }, allowed)).toBe("regressed");
});

it("#9322 the report has a row per program", () => {
  const table = report(
    [
      {
        name: "richards",
        rounds: [
          [1.5, 3],
          [1.6, 3.2],
        ],
      },
      { name: "splay", identical: true },
    ],
    NOBODY,
  );
  expect(table.text.split("\n").slice(2, 4)).toEqual([
    "| richards | 1.50 ms | 3.00 ms | 2.00 times as long | regressed |",
    "| splay |  |  | same code | identical |",
  ]);
});

it("#9322 the merge queue runs the guard against the commit an entry is built on", () => {
  const ci = readFileSync(join(import.meta.dirname, "../.github/workflows/ci.yml"), "utf8");
  const lanes = ci.slice(ci.indexOf("\n  quality-lane:"), ci.indexOf("\n  quality:"));
  expect(lanes).toContain('{"lane":"speed","measures":"benchmarks/speed-guard"}');
  expect(lanes).toContain("matrix.measures && github.event_name != 'push'");
  expect(lanes).toContain("run: pnpm run check:speed --base HEAD^1");
});

it("#9404 the queue restores the Octane sources that a push to main has cached", () => {
  const ci = readFileSync(join(import.meta.dirname, "../.github/workflows/ci.yml"), "utf8");
  const steps = [...ci.matchAll(/uses: (actions\/cache\S*)\n {8}with:\n {10}path: \.octane-cache\n {10}key: (.+)/g)];
  expect(steps.map((step) => step[1])).toEqual(["actions/cache@v5", "actions/cache/restore@v5"]);
  expect(steps[0]![2]).toBe(steps[1]![2]);
});
