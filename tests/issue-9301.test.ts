// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9301 — the issue board shows current figures, every live issue, and the newest finished issue first.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error — plain JS module without types
import { compareCompletion, loadIssues } from "../website/dashboard/load-issues.js";

const ROOT = resolve(import.meta.dirname, "..");
// A git hook names the real repository in the environment, and `loadIssues` asks git.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
const project = mkdtempSync(join(tmpdir(), "issue-9301-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));

const issueDir = join(project, "plan/issues");
mkdirSync(join(issueDir, "sprints/47"), { recursive: true });
const write = (file: string, frontmatter: string) =>
  writeFileSync(join(issueDir, file), `---\n${frontmatter}\n---\n\n# Title\n`);
write("10-old.md", "id: 10\nstatus: done\ncompleted: 2026-03-01\nsprint: 3");
write("20-late.md", "id: 20\nstatus: done\ncompleted: 2026-12-25\nsprint: current");
write("30-early.md", "id: 30\nstatus: done\ncompleted: 2026-12-01");
write("31-same-day.md", "id: 31\nstatus: done\ncompleted: 2026-12-25");
write("40-undated.md", "id: 40\nstatus: done");
write("sprints/47/50-in-folder.md", "id: 50\nstatus: ready");

describe("#9301 issue board", () => {
  const issues: { id: string; sprint: string; completed: string; status: string }[] = loadIssues(project);

  it("counts an issue without a sprint as current work", () => {
    const sprints = Object.fromEntries(issues.map(({ id, sprint }) => [id, sprint]));
    expect(sprints).toEqual({ 10: "3", 20: "current", 30: "current", 31: "current", 40: "current", 50: "47" });
  });

  it("puts the newest completion on top, then the newest id, and undated issues last", () => {
    const done = issues.filter(({ status }) => status === "done").sort(compareCompletion);
    expect(done.map(({ id }) => id)).toEqual(["31", "20", "30", "10", "40"]);
  });

  it("reads its score from the results of the shown targets only", () => {
    const page = readFileSync(join(ROOT, "website/dashboard/index.html"), "utf8");
    const results = [...page.matchAll(/["'`]([^"'`]*benchmarks\/results\/[^"'`]*|https:\/\/raw\.[^"'`]*)["'`]/g)];
    expect(results.map(([, url]) => url)).toEqual(["../benchmarks/results/test262-standalone-report.json"]);
    expect(page).toContain("fetchShown(MEASUREMENT_URL)");
    expect(readFileSync(join(ROOT, "scripts/build-pages.js"), "utf8")).toContain('"test262-standalone-ir-report.json"');
  });
});
