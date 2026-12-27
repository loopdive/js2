// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileProject } from "../../src/index.js";
import { setPreparedValidation } from "../../src/shared/contracts/prepared-validation.js";
import { yieldToRpc } from "./prepared-compile-after-rpc.js";
import { printedBy } from "./prepared-stdout.js";

/**
 * (#9315) Runs programs of `tests/fixtures/issue-9315`, which compare their answers with those of Endo's package.
 * The compiler's self-checks are off for them: with them one takes over a minute and the whole heap of a test. The
 * small programs of `issue-9315-ses-package.test.ts` contain the same library and are compiled with them.
 */
export function answersLikeSes(...programs: string[]): void {
  describe.each(programs)("#9315 %s answers like ses 2.4.1", (program) => {
    it.each(["standalone", "linear"] as const)(
      "%s",
      async (target) => {
        await yieldToRpc();
        setPreparedValidation(false);
        const entry = fileURLToPath(new URL(`../fixtures/issue-9315/${program}.mjs`, import.meta.url));
        const result = await compileProject(entry, { ir: true, target, allowJs: true });
        expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
        expect(printedBy(result.binary)).toMatch(/^\d+ cases, 0 failures\n$/);
      },
      180_000,
    );
  });
}
