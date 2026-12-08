// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7901 — root-suite shard 11/12 ran 115 min on main (the others 17 to 71 min) because issue-tests-gate sliced the
 * sorted population into contiguous ranges, so the dense run of heavy issue-73xx prepared-path files landed in one
 * shard. The gate now shards round-robin with known-failures-gate's `shardSlice`. A bisection run (#7518) is also
 * capped at the shard's deadline, not only at its own budget (#7904 review L1).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bisectUntaggedErrors, shardSlice } from "../scripts/known-failures-gate.mjs";

const REPO_ROOT = join(import.meta.dirname, "..");

describe("#7901 root-suite shards are balanced and deadline-bounded", () => {
  it("issue-tests-gate shards with the shared round-robin slice, not its own contiguous one", () => {
    const src = readFileSync(join(REPO_ROOT, "scripts", "issue-tests-gate.mjs"), "utf8");
    expect(src).toMatch(/import \{[^}]*\bshardSlice\b[^}]*\} from "\.\/known-failures-gate\.mjs"/);
    expect(src).not.toMatch(/function shardSlice\(/);
    expect(shardSlice(["a", "b", "c", "d", "e", "f", "g"], "2/3")).toEqual(["b", "e"]);
  });

  describe("a bisection run past the shard's deadline", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("does not start, although its own budget is left", async () => {
      // A step timeout equal to the deadline reserve puts the deadline at the gate's start, so it has passed.
      vi.stubEnv("KNOWN_FAILURES_STEP_TIMEOUT_MIN", "15");
      const calls: string[][] = [];
      const runOnce = async (_root: string, _toRel: unknown, part: string[]) => {
        calls.push(part);
        return { ended: new Map(), started: new Set(part), timedOut: false, code: 0, runEnd: "passed", runErrors: [] };
      };
      const error = 'Error: [vitest-worker]: Timeout calling "onTaskUpdate"';
      const labels = await bisectUntaggedErrors(
        "/r",
        null,
        ["a.test.js", "b.test.js"],
        [error],
        { ended: new Map(), timedOut: false, runErrors: [error] },
        { serial: false, heapMb: 1024, timeoutMs: 60_000 },
        { budgetMs: 900_000, spentMs: 0, label: "t" },
        runOnce,
      );
      expect(calls).toEqual([]);
      expect(labels.get(error)).toBe("(#7518 bisection: budget spent before it was located)");
    });
  });
});
