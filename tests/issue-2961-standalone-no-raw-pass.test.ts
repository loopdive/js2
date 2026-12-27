import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyError } from "./test262-runner.js";

describe("#2961 standalone Test262 passes are always host-free", () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it("reclassifies legacy leaky-pass rows when building a standalone report", () => {
    tempDir = mkdtempSync(join(tmpdir(), "issue-2961-"));
    const input = join(tempDir, "results.jsonl");
    const output = join(tempDir, "report.json");
    writeFileSync(
      input,
      [
        {
          file: "test/host-free.js",
          category: "language/expressions",
          status: "pass",
          scope: "standard",
          scope_official: true,
        },
        {
          file: "test/leaky.js",
          category: "language/expressions",
          status: "pass",
          imports: ["env::__create_generator"],
          host_import_leak_class: "iterator_protocol",
          scope: "standard",
          scope_official: true,
        },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n") + "\n",
    );

    execFileSync(
      "node",
      ["scripts/build-test262-report.mjs", "--input", input, "--output", output, "--target", "standalone"],
      { cwd: process.cwd(), stdio: "pipe" },
    );

    const report = JSON.parse(readFileSync(output, "utf8"));
    expect(report.summary).toMatchObject({
      total: 2,
      pass: 1,
      compile_error: 1,
      host_free_pass: 1,
    });
    expect(report.summary.leaky_pass).toBeUndefined();
    expect(report.error_categories.host_import_leak).toBe(1);
    expect(report.root_cause_map.total_non_pass_non_skip).toBe(1);
  });

  // (#6979) The S7 chain refuses at compile time what #2961 reported as a leak; the root cause and
  // the category stay the same. Rows: the eight `Error.isError` files PR #7226's merge_group left
  // unclassified with the new text.
  it("classifies the S7 retired-host-import refusal as the same host-import root cause", () => {
    const retired =
      "The host-semantic implementation was removed (#6979); this module would need retired host imports: env::__error_isError (env builtin '__error_isError' is not an adapter, capability, lifecycle hook or accelerator). The construct has no native lowering yet — a native regime gap belongs to #5385.";
    expect(classifyError(retired)).toBe("host_import_leak");
  });
});
