// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7906 — a Prepared compile blocks the vitest worker for seconds. A helper that compiles without first yielding to
 * vitest's RPC leaves a reply unread past its deadline, and on Node 25 the run exits 1 with `Timeout calling
 * "onTaskUpdate"` although every test passed (tests/issue-7372-annexb-script-block-functions.test.ts did). The Prepared
 * helpers therefore compile only through `compileAfterRpc`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HELPERS = join(import.meta.dirname, "helpers");

describe("#7906 the Prepared test helpers yield to vitest's RPC before every compile", () => {
  it.each(["prepared-node-agreement.ts", "prepared-script-run.ts"])(
    "%s calls compile only through compileAfterRpc",
    (file) => {
      const src = readFileSync(join(HELPERS, file), "utf8");
      expect(src.match(/\bcompile\(/g) ?? []).toEqual(file === "prepared-node-agreement.ts" ? ["compile("] : []);
      expect(src).toMatch(/\bcompileAfterRpc\(/);
    },
  );
});
