// Thin vitest wrapper around the clsx dogfood harness (#3748).

import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runDogfoodScript } from "./run-dogfood-script";
// @ts-expect-error — .mjs harness, no .d.ts (pure tooling)
import { setupClsx } from "./setup-clsx.mjs";
// @ts-expect-error — .mjs harness, no .d.ts (pure tooling)
import { CLSX_OPS } from "./clsx-ops.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

const BASELINE_TOTAL = 18;

describe("clsx dogfood harness (#3748)", () => {
  it("acquires the pinned clsx tarball and passes the integrity gate", () => {
    const { version, pin } = setupClsx();
    expect(version).toBe("2.1.1");
    expect(pin.shasum).toMatch(/^[0-9a-f]{40}$/);
  });

  it("op list matches the known baseline count", () => {
    expect(CLSX_OPS.length).toBe(BASELINE_TOTAL);
  });

  // Same rationale as acorn.test.ts/marked.test.ts: run as a CHILD PROCESS so
  // a synchronous compile never blocks the vitest worker's event loop / RPC
  // heartbeat. Opt-in (DOGFOOD_CLSX=1) — the canonical entrypoint is
  // `pnpm run dogfood:clsx`.
  const heavy = process.env.DOGFOOD_CLSX === "1" ? it : it.skip;
  heavy("matches the complete native string for each compiled operation", { timeout: 60_000 }, async () => {
    const out = await runDogfoodScript(join(HERE, "clsx-harness.mjs"), ["--json"]);
    const report = JSON.parse(out);

    expect(report.clsx?.version).toBe("2.1.1");
    expect(report.compile).toBeTruthy();
    expect(report.validation).toBeTruthy();
    expect(report.compile.success).toBe(true);
    expect(report.validation.validates).toBe(true);
    expect(report.diff.runnable).toBe(true);

    expect(report.diff.ops).toHaveLength(BASELINE_TOTAL);
    for (const [index, { name }] of CLSX_OPS.entries()) {
      const result = report.diff.ops[index];
      expect(result).toMatchObject({ op: name, status: "equal", nativeValue: expect.any(String) });
      expect(result.compiledValue, name).toBe(result.nativeValue);
    }
  });
});
