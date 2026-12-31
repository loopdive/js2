/**
 * #1222 — wasm-hash noise filter for PR regression gate.
 *
 * The dev-self-merge gate counts pass→fail transitions as regressions, but
 * symmetric flip noise (CI runner variance: scheduling, memory pressure, GC
 * timing) inflates that count even when the compiled Wasm binary is byte-
 * identical on both base and branch. Pass→fail flips on identical Wasm cannot
 * be real compiler regressions.
 *
 * The fix is to record a 12-char sha256 hex digest of the binary in each
 * test262 result entry, and to filter regressions in `diff-test262.ts` so
 * that byte-identical "regressions" no longer count.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
describe("#1222 — wasm-hash noise filter", () => {
  it("diff-test262 exits non-zero for net-negative wasm-changing regressions", () => {
    const dir = mkdtempSync(join(tmpdir(), "diff-test262-net-"));
    try {
      const baseline = join(dir, "baseline.jsonl");
      const candidate = join(dir, "candidate.jsonl");
      writeFileSync(baseline, `${JSON.stringify({ file: "a.js", status: "pass", wasm_sha: "aaaaaaaaaaaa" })}\n`);
      writeFileSync(
        candidate,
        `${JSON.stringify({
          file: "a.js",
          status: "compile_error",
          error_category: "wasm_compile",
          wasm_sha: null,
        })}\n`,
      );

      expect(() =>
        execFileSync(process.execPath, [
          "--experimental-strip-types",
          "scripts/diff-test262.ts",
          baseline,
          candidate,
          "--quiet",
        ]),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("diff-test262 exits zero when improvements offset wasm-changing regressions", () => {
    const dir = mkdtempSync(join(tmpdir(), "diff-test262-net-"));
    try {
      const baseline = join(dir, "baseline.jsonl");
      const candidate = join(dir, "candidate.jsonl");
      writeFileSync(
        baseline,
        [
          { file: "a.js", status: "pass", wasm_sha: "aaaaaaaaaaaa" },
          { file: "b.js", status: "fail", wasm_sha: null },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
      writeFileSync(
        candidate,
        [
          { file: "a.js", status: "compile_error", error_category: "wasm_compile", wasm_sha: null },
          { file: "b.js", status: "pass", wasm_sha: "bbbbbbbbbbbb" },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );

      const out = execFileSync(process.execPath, [
        "--experimental-strip-types",
        "scripts/diff-test262.ts",
        baseline,
        candidate,
        "--quiet",
      ]).toString();
      expect(out).toContain("=== Net: +0 pass (1 → 1) ===");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
