// #8985 — the pre-push hook runs the quick gates of CI's `quality` job. Driven through the real script with a stub
// `pnpm` on PATH.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");
const SCRIPT = join(ROOT, "scripts", "hooks", "quality-ratchets.sh");
const bin = mkdtempSync(join(tmpdir(), "quality-ratchets-"));
afterAll(() => rmSync(bin, { recursive: true, force: true }));

const text = readFileSync(SCRIPT, "utf8");
const gates = /^gates="\n([\s\S]*?)\n"$/m.exec(text)![1].split("\n");
const allGates = /gates="(.* \$gates .*)"/
  .exec(text)![1]
  .split(" ")
  .flatMap((gate) => (gate === "$gates" ? gates : gate));

/** Runs the script; the stub fails the given gates. */
function run(failing: string[] = [], ...args: string[]) {
  const pnpm = join(bin, "pnpm");
  const arms = failing.map((gate) => `check:${gate}) echo "finding of ${gate}"; exit 1 ;;`).join("\n");
  writeFileSync(
    pnpm,
    `#!/bin/sh\necho "$3 $ISSUE_COVERAGE_BASE $VERDICT_ORACLE_BASE" >> "${bin}/calls"\ncase "$3" in\n${arms}\n*) ;;\nesac\n`,
  );
  chmodSync(pnpm, 0o755);
  rmSync(join(bin, "calls"), { force: true });
  const result = spawnSync("sh", [SCRIPT, "origin/main", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  return { ...result, calls: readFileSync(join(bin, "calls"), "utf8").trim().split("\n").sort() };
}

describe("#8985 quality ratchets before the push", () => {
  it("fails when xargs cannot dispatch the checks", () => {
    const runner = join(bin, "xargs");
    writeFileSync(runner, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    try {
      const { status, stderr } = spawnSync("sh", [SCRIPT, "origin/main"], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("could not run all checks");
    } finally {
      rmSync(runner);
    }
  });

  it("runs every gate once, against the given main ref", () => {
    const { status, stdout, calls } = run();
    expect({ status, stdout }).toEqual({ status: 0, stdout: "" });
    expect(calls).toEqual(gates.map((gate) => `check:${gate} origin/main origin/main`).sort());
  });

  it("fails with the output of the failing gates only, after running all of them", () => {
    const { status, stdout, calls } = run([gates[0], gates.at(-1)!]);
    expect(status).toBe(1);
    expect(stdout.match(/^finding of .*/gm)?.sort()).toEqual(
      [`finding of ${gates[0]}`, `finding of ${gates.at(-1)}`].sort(),
    );
    expect(calls).toHaveLength(gates.length);
  });

  it("with --all, runs the slower gates and the size budgets too", () => {
    const { status, calls } = run([], "--all");
    expect(status).toBe(0);
    expect(calls).toEqual(allGates.map((gate) => `check:${gate} origin/main origin/main`).sort());
    expect(run(["dead-exports"], "--all")).toMatchObject({
      status: 1,
      stdout: expect.stringContaining("finding of dead-exports"),
    });
  });

  it("runs all of them in a pull request's cheap gate", () => {
    const workflow = readFileSync(join(ROOT, ".github", "workflows", "test262-sharded.yml"), "utf8");
    expect(workflow).toContain("run: sh scripts/hooks/quality-ratchets.sh HEAD^1 --all\n");
  });

  it("lists only gates that the merge queue runs", () => {
    const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    for (const gate of allGates) {
      expect(ci, gate).toMatch(new RegExp(`pnpm run check:${gate}$`, "m"));
      expect(scripts, gate).toHaveProperty([`check:${gate}`]);
    }
    expect(readFileSync(join(ROOT, ".husky", "pre-push"), "utf8")).toContain("scripts/hooks/quality-ratchets.sh");
  });
});
