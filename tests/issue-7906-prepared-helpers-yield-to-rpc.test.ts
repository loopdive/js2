// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7906 — a Prepared compile blocks the vitest worker for seconds. A helper that compiles without first yielding to
 * vitest's RPC leaves a reply unread past its deadline, and on Node 25 the run exits 1 with `Timeout calling
 * "onTaskUpdate"` although every test passed (tests/issue-7372-annexb-script-block-functions.test.ts did). The test
 * helpers therefore take the Prepared entry's compiles only from prepared-compile-after-rpc.ts.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HELPERS = join(import.meta.dirname, "helpers");
const ENTRY_IMPORT = /import\s*(type\s*)?\{([^}]*)\}\s*from\s*"\.\.\/\.\.\/src\/test262\/test262-prepared-entry\.js"/g;

describe("#7906 the test helpers compile on the Prepared entry only after a yield to vitest's RPC", () => {
  it.each(readdirSync(HELPERS).filter((file) => file !== "prepared-compile-after-rpc.ts"))(
    "%s does not import the entry's compile or compileMulti",
    (file) => {
      const imported = [...readFileSync(join(HELPERS, file), "utf8").matchAll(ENTRY_IMPORT)]
        .filter((match) => !match[1])
        .flatMap((match) => match[2]!.split(",").map((name) => name.trim()));
      expect(imported.filter((name) => name === "compile" || name === "compileMulti")).toEqual([]);
    },
  );
});
