import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Issue #1554 — --standalone and --allow-fs are logically mutually exclusive
// (--standalone refuses all JS-host imports; --allow-fs enables node:fs JS-host
// imports). The CLI must reject the combination at parse time. Since #8089
// standalone is the default target, so `--allow-fs` needs `--target node`.

function runCli(extraArgs: string): { stdout: string; stderr: string; status: number } {
  const dir = mkdtempSync(path.join(tmpdir(), "issue-1554-cli-"));
  const inFile = path.join(dir, "input.ts");
  writeFileSync(inFile, `export function test(): number { return 42; }`);
  const cmd = `npx -y tsx ${JSON.stringify(path.resolve("src/cli.ts"))} ${JSON.stringify(inFile)} -o ${JSON.stringify(dir)} --no-dts --quiet ${extraArgs}`;
  try {
    const stdout = execSync(cmd, { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] }).toString();
    return { stdout, stderr: "", status: 0 };
  } catch (e) {
    const err = e as { stdout?: Buffer; stderr?: Buffer; status?: number };
    return {
      stdout: err.stdout?.toString() ?? "",
      stderr: err.stderr?.toString() ?? "",
      status: err.status ?? 1,
    };
  }
}

describe("issue #1554 — --standalone and --allow-fs are mutually exclusive", () => {
  it("rejects --standalone --allow-fs with exit 1 and clear error", () => {
    const { stderr, status } = runCli("--standalone --allow-fs");
    expect(status).toBe(1);
    expect(stderr).toMatch(/--allow-fs needs a JS-host target/);
  });

  it("rejects --target standalone --allow-fs (long form) the same way", () => {
    const { stderr, status } = runCli("--target standalone --allow-fs");
    expect(status).toBe(1);
    expect(stderr).toMatch(/--allow-fs needs a JS-host target/);
  });

  it("accepts --standalone alone", () => {
    const { status } = runCli("--standalone");
    expect(status).toBe(0);
  });

  it("rejects --allow-fs alone (standalone default target)", () => {
    const { stderr, status } = runCli("--allow-fs");
    expect(status).toBe(1);
    expect(stderr).toMatch(/--allow-fs needs a JS-host target/);
  });

  it("accepts --allow-fs with a JS-host target", () => {
    const { status } = runCli("--target node --allow-fs");
    expect(status).toBe(0);
  });
});
