/**
 * #8546 — the root suite costs ~8 runner hours a run. It may take runners from the merge queue only when its result
 * can gate a merge, and on main one run at a time.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = (file: string) =>
  readFileSync(join(import.meta.dirname, "..", ".github", "workflows", file), "utf8").replace(/^\s*#.*\n/gm, "");
const ci = workflow("ci.yml");
const caller = /\n {2}root-suite:\n((?: {4,}.*\n)+)/.exec(ci)![1]!;

describe("#8546 root suite runner use", () => {
  it("runs in the merge queue only once its baseline is seeded", () => {
    expect(ci).toContain("root_suite_seeded: ${{ steps.root_suite.outputs.seeded }}");
    expect(ci).toMatch(/id: root_suite\n\s+run: if \[ -f scripts\/issue-tests-baseline\.json \]/);
    expect(caller).toMatch(
      /github\.event_name != 'merge_group' \|\|\s+\(needs\.changes\.outputs\.root_suite_seeded == 'true'/,
    );
  });

  it("shares one group across pushes, and never cancels a run that started", () => {
    expect(caller).toContain("group: root-suite-${{ github.event_name == 'push' && 'main' || github.run_id }}");
    expect(caller).toContain("cancel-in-progress: false");
  });

  it("no second workflow runs the same files on every push", () => {
    expect(workflow("issue-tests.yml")).not.toMatch(/^ {2}push:/m);
  });
});
