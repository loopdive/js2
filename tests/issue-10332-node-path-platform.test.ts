// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { END } from "../scripts/node-lib/commonjs.mts";
import { endingOf } from "../scripts/node-tests/measure.mts";
import { verdictOf } from "../scripts/node-tests/verdict.mts";
import { summarize } from "../scripts/node-tests/summary.mts";

const observed = { missingModules: [], conditionalModules: [], unverified: [] };
it.each(["Windows only", "this test is Windows-specific."])(
  "requires a clean finish for the platform skip %s",
  (message) => {
    const skip = "1..0 # Skipped: " + message;
    const clean = END + "null";
    const run = (...lines: string[]) => verdictOf({ ...observed, ...endingOf(lines) });
    expect(run(skip, clean)).toEqual({ status: "platform-skip", reason: skip });
    expect(run(skip).status).toBe("fail");
    expect(run(skip + " missing a feature", clean).status).toBe("fail");
    expect(verdictOf({ ...observed, skipped: skip, missingModules: ["fs"] }).status).toBe("compile-refusal");
    expect(run(skip, END + JSON.stringify("module failed"))).toEqual({ status: "fail", reason: "module failed" });
    expect(run(END + JSON.stringify(skip)).status).toBe("fail");
    expect(run("1..0 # Skipped: missing feature", clean).status).toBe("fail");
    expect(verdictOf({ ...observed, skipped: skip, thrown: "trap" }).status).toBe("fail");
  },
);

it("retains the platform skip in the inventory but removes it from both pass rates", () => {
  const applicable = Array.from({ length: 15 }, (_, i) => `test-path-${i}.js`);
  const skipped = "test-path-win32-normalize-device-names.js";
  const summary = summarize(
    [...applicable, skipped],
    [...applicable.map((file) => ({ file, status: "pass" as const })), { file: skipped, status: "platform-skip" }],
  );
  expect(summary).toMatchObject({
    files: 16,
    inScope: 15,
    unmeasured: 0,
    counts: { pass: 15, fail: 0, "platform-skip": 1 },
    passRateAll: "15/15 (100.0 %)",
    passRateInScope: "15/15 (100.0 %)",
  });
});

it("still counts a failing Win32 API test and an unmeasured file on Linux", () => {
  const files = ["test-path-win32-exists.js", "missing.js", "test-path-posix-exists.js"];
  expect(
    summarize(files, [
      { file: files[0]!, status: "fail" },
      { file: files[2]!, status: "pass" },
    ]),
  ).toMatchObject({ inScope: 3, unmeasured: 1, passRateInScope: "1/3 (33.3 %)" });
});
