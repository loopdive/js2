// #10657: the website takes the results of the newest daily run of CPython's tests, and the history keeps every point.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useDailyResults } from "../scripts/cpython-site-results.mjs";

const RESULTS = "website/public/benchmarks/results";
const point = (commit: string, day: number) => ({ commit, timestamp: `2026-12-${day}T00:00:00.000Z` });
const artifact = (id: number, day: number, run = {}) => ({
  expired: false,
  created_at: `2026-12-${day}T02:00:00Z`,
  workflow_run: { id, head_branch: "main", head_repository_id: 1, repository_id: 1, ...run },
});

let root: string;
const write = (folder: string, history: object[], results: string) => {
  writeFileSync(join(folder, "cpython-history.json"), JSON.stringify(history));
  writeFileSync(join(folder, "cpython-tests.json"), JSON.stringify(results));
};
const read = (file: string) => JSON.parse(readFileSync(join(root, RESULTS, file), "utf8"));

/** GitHub with these artifacts. Each has the points `measured`. */
const github =
  (artifacts: object[], measured: object[] = []) =>
  (args: string[]) => {
    if (args[0] === "api") return JSON.stringify({ artifacts });
    write(args.at(-1)!, measured, `run ${args[2]}`);
    return "";
  };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cpython-site-"));
  mkdirSync(join(root, RESULTS), { recursive: true });
  write(join(root, RESULTS), [point("a", 28), point("b", 30)], "committed");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("takes the newest run of main and joins the histories", () => {
  const artifacts = [
    artifact(1, 30),
    artifact(2, 31),
    { ...artifact(3, 31), expired: true },
    artifact(4, 31, { head_branch: "topic" }),
    artifact(5, 31, { head_repository_id: 2 }),
  ];
  useDailyResults({ root, gh: github(artifacts, [point("b", 30), point("c", 31)]) });
  expect(read("cpython-tests.json")).toBe("run 2");
  expect(read("cpython-history.json").map(({ commit }: { commit: string }) => commit)).toEqual(["a", "b", "c"]);
});

it("keeps committed results that are newer, and those of a repository without a run", () => {
  useDailyResults({ root, gh: github([artifact(1, 29)], [point("between", 29)]) });
  useDailyResults({ root, gh: github([]) });
  expect(read("cpython-tests.json")).toBe("committed");
  expect(read("cpython-history.json")).toHaveLength(3);
});

it("is part of the website's build, which starts after each daily run", () => {
  const workflow = (name: string) => readFileSync(resolve(import.meta.dirname, "../.github/workflows", name), "utf8");
  const deploy = workflow("deploy-pages.yml");
  expect(deploy.match(/workflows: (\[.*\])/)![1]).toContain('"CPython tests"');
  expect(deploy.indexOf("scripts/cpython-site-results.mjs")).toBeLessThan(deploy.indexOf("pnpm build:pages"));
  expect(workflow("cpython-tests.yml")).toMatch(/^name: CPython tests$/m);
});
