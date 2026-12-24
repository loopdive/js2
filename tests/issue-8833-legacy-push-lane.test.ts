// #8833: the legacy completed-edition lane that follows every merge runs one at
// a time. A waiting run that a newer merge replaced is no failure; a lane whose
// shards started and did not finish still is.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(process.cwd(), ".github/workflows", file), "utf8");
const sharded = read("test262-sharded.yml");
const shards = read("test262-legacy-shards.yml");

/** The dedented `run: |` script of the step called `name`. */
function script(name: string): string {
  const step = sharded.slice(sharded.indexOf(`- name: ${name}\n`));
  const body = /\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(step)![1]!;
  return body.replace(/^ {10}/gm, "").replace(/\$\{\{.*?\}\}/g, "-");
}

/** Run the shard-result step against a fake `gh` that applies its --jq to `jobs`. */
function shardVerdict(maybeReplaced: boolean, jobs?: { name: string; steps: unknown[] }[]) {
  const dir = mkdtempSync(join(tmpdir(), "js2-8833-"));
  writeFileSync(join(dir, "jobs.json"), JSON.stringify({ jobs }));
  writeFileSync(join(dir, "gh"), `#!/bin/bash\n${jobs ? `jq "\${@: -1}" "${dir}/jobs.json"` : "exit 1"}\n`);
  chmodSync(join(dir, "gh"), 0o755);
  return spawnSync("bash", ["-e", "-c", script("Fail if required test262 shards did not succeed")], {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      MAYBE_REPLACED: String(maybeReplaced),
    },
    encoding: "utf8",
  }).status;
}

/** Outputs of the plan's legacy step. */
function legacyPlan(event: string): Record<string, string> {
  const out = join(mkdtempSync(join(tmpdir(), "js2-8833-")), "out");
  spawnSync("bash", ["-e", "-c", script("Select the legacy lane's scope (#7537)")], {
    env: { ...process.env, EVENT_NAME: event, GITHUB_OUTPUT: out },
  });
  return Object.fromEntries(
    readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=") as [string, string]),
  );
}

describe("#8833 the legacy lane on push runs one at a time", () => {
  it("push runs share one slot, a daily or manual run has its own, and none is cut off", () => {
    const caller = sharded.slice(sharded.indexOf("\n  test262-shard:\n"), sharded.indexOf("\n  merge-report:\n"));
    expect(caller).toContain(
      "group: test262-legacy-shards-${{ github.event_name == 'push' && 'main' || github.run_id }}\n      cancel-in-progress: false",
    );
    expect(caller).toContain("uses: ./.github/workflows/test262-legacy-shards.yml");
  });

  it("the caller passes exactly the inputs the shard workflow declares", () => {
    const names = (text: string) => [...text.matchAll(/^ {6}([a-z_]+):/gm)].map((m) => m[1]!).sort();
    const passed = sharded.slice(
      sharded.indexOf("    with:\n", sharded.indexOf("\n  test262-shard:\n")),
      sharded.indexOf("\n  merge-report:\n"),
    );
    expect(names(passed)).toEqual(names(shards.slice(shards.indexOf("    inputs:\n"), shards.indexOf("\nenv:\n"))));
  });

  it("push measures the completed editions on 8 runners, the daily run everything on 20", () => {
    expect(legacyPlan("push")).toMatchObject({
      scope: "completed",
      max_parallel: "8",
    });
    expect(legacyPlan("schedule")).toMatchObject({
      scope: "full",
      chunks: "102",
      max_parallel: "20",
    });
  });

  const shard = (steps: unknown[]) => ({
    name: "legacy test262 / test262 standalone shard 1",
    steps,
  });
  const other = { name: "cheap gate (main-ancestor + lint)", steps: [{}] };

  it("a run replaced while it waited is green", () => {
    expect(shardVerdict(true, [other, shard([])])).toBe(0);
  });

  it("a lane that started and was cut off, or that cannot be looked up, is red", () => {
    expect(shardVerdict(true, [other, shard([{}]), shard([])])).toBe(1);
    expect(shardVerdict(true)).not.toBe(0);
    expect(shardVerdict(false, [other, shard([])])).toBe(1);
  });
});
