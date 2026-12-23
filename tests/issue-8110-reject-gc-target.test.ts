// #8110 (slice 3b of #8057) — the JS host mode left main: every spelling that
// selected it is a compile error naming branch `js-host-mode`. The remaining
// targets (standalone, wasi, linear) keep compiling, objects included.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compile, compileToObject } from "../src/index.js";
import { JS_HOST_MODE_BRANCH, resolveCompileTargetProfile } from "../src/target-profile.js";

const SOURCE = "export function add(a: number, b: number): number { return a + b; }";
const BRANCH_HINT = `branch ${JS_HOST_MODE_BRANCH}`;

function runCli(extraArgs: readonly string[]): { stderr: string; status: number } {
  const dir = mkdtempSync(path.join(tmpdir(), "issue-8110-cli-"));
  const inFile = path.join(dir, "input.ts");
  writeFileSync(inFile, SOURCE);
  const args = ["-y", "tsx", path.resolve("src/cli.ts"), inFile, "-o", dir, "--no-dts", "--quiet", ...extraArgs];
  try {
    execFileSync("npx", args, { stdio: ["ignore", "pipe", "pipe"] });
    return { stderr: "", status: 0 };
  } catch (e) {
    const err = e as { stderr?: Buffer; status?: number };
    return { stderr: err.stderr?.toString() ?? "", status: err.status ?? 1 };
  }
}

describe("#8110 the JS host mode is a compile error on main", () => {
  it('rejects target: "gc" in compile, compileToObject and the profile resolver', async () => {
    await expect(compile(SOURCE, { target: "gc" })).rejects.toThrow(BRANCH_HINT);
    expect(() => compileToObject(SOURCE, { target: "gc" })).toThrow(BRANCH_HINT);
    expect(() => resolveCompileTargetProfile({ target: "gc" })).toThrow('target: "gc"');
  });

  it("rejects allowFs, host accelerators and reified-host direct eval, which only the JS host mode had", async () => {
    await expect(compile(SOURCE, { allowFs: true })).rejects.toThrow(BRANCH_HINT);
    await expect(compile(SOURCE, { directEval: "reified-host" })).rejects.toThrow(BRANCH_HINT);
    await expect(compile(SOURCE, { hostAccelerators: ["regexp"] })).rejects.toThrow(BRANCH_HINT);
  });

  it.each(["standalone", "wasi", "linear"] as const)("still compiles %s, objects included", async (target) => {
    const result = await compile(SOURCE, { target });
    expect(result.success, result.errors.map((e) => e.message).join("; ")).toBe(true);
    const object = compileToObject(SOURCE, { target });
    expect(object.success).toBe(true);
    expect(WebAssembly.validate(object.object)).toBe(true);
  });

  it.each([
    [["--target", "gc"], "--target gc"],
    [["--target", "web"], "--target web"],
    [["--target=node"], "--target node"],
    [["--target", "deno"], "--target deno"],
    [["--allow-fs"], "--allow-fs"],
    [["--host-accelerator", "regexp"], "--host-accelerator"],
  ])("the CLI refuses %j with exit 1", (args, flag) => {
    const { stderr, status } = runCli(args);
    expect(status).toBe(1);
    expect(stderr).toContain(`${flag} needs the JS host mode`);
    expect(stderr).toContain(BRANCH_HINT);
  });

  it("the CLI still compiles the default target", () => {
    expect(runCli([]).status).toBe(0);
  });
});
