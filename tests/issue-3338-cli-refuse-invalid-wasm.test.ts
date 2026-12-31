import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Issue #3338: the CLI validates the final binary before it writes any output. No program is known that compiles to an
// invalid one, so the refusal itself has no case here.

const CLI = path.resolve("src/cli.ts");

const VALID_SOURCE = `export function add(a: number, b: number): number {
  return a + b;
}
`;

interface RunResult {
  status: number;
  stderr: string;
  dir: string;
  name: string;
}

function runCli(source: string, extraArgs: string[]): RunResult {
  const dir = mkdtempSync(path.join(tmpdir(), "issue-3338-"));
  const name = "input";
  const inFile = path.join(dir, `${name}.ts`);
  writeFileSync(inFile, source);
  try {
    execFileSync("npx", ["-y", "tsx", CLI, inFile, "--quiet", "-o", dir, ...extraArgs], {
      cwd: process.cwd(),
      stdio: "pipe",
      encoding: "utf-8",
    });
    return { status: 0, stderr: "", dir, name };
  } catch (err) {
    const e = err as { status?: number; stderr?: Buffer | string };
    const stderr = e.stderr == null ? "" : typeof e.stderr === "string" ? e.stderr : e.stderr.toString("utf-8");
    return { status: e.status ?? 1, stderr, dir, name };
  }
}

// The set of artifacts the CLI would normally write next to the input.
function emittedArtifacts(dir: string, name: string): string[] {
  return [`${name}.wasm`, `${name}.wat`, `${name}.d.ts`, `${name}.imports.js`, `${name}.wit`].filter((f) =>
    existsSync(path.join(dir, f)),
  );
}

describe("issue #3338 — the CLI publishes only binaries that validate", () => {
  it("valid source (default mode): exits zero and writes its artifacts", () => {
    const r = runCli(VALID_SOURCE, ["--target", "standalone"]);
    expect(r.status).toBe(0);
    const artifacts = emittedArtifacts(r.dir, r.name);
    expect(artifacts).toContain("input.wasm");
    // The published .wasm must actually validate.
    const bytes = readFileSync(path.join(r.dir, "input.wasm"));
    expect(WebAssembly.validate(bytes)).toBe(true);
  }, 60_000);

  it("valid source (--no-optimize): exits zero and writes a valid .wasm", () => {
    const r = runCli(VALID_SOURCE, ["--target", "standalone", "--no-optimize"]);
    expect(r.status).toBe(0);
    expect(emittedArtifacts(r.dir, r.name)).toContain("input.wasm");
    const bytes = readFileSync(path.join(r.dir, "input.wasm"));
    expect(WebAssembly.validate(bytes)).toBe(true);
  }, 60_000);
});
