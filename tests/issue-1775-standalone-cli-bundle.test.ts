import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildStandaloneCli } from "../scripts/build-standalone-cli.mjs";

it(
  "#1775 the bundled command line compiles and checks types away from node_modules",
  { timeout: 120_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "js2-standalone-"));
    try {
      const cli = join(dir, "js2.mjs");
      await buildStandaloneCli({ outfile: cli });
      writeFileSync(
        join(dir, "a.ts"),
        "export function half(n: number): number { return n / 2; }\nconst s: string = 1;\n",
      );
      const run = (...options: string[]) =>
        execFileSync(process.execPath, [cli, "a.ts", ...options], { cwd: dir, encoding: "utf8", stdio: "pipe" });
      expect(run()).toContain("a.wasm");
      let refused = "";
      try {
        run("--check-types");
      } catch (error) {
        refused = String((error as { stderr: string }).stderr);
      }
      expect(refused).toContain("Type 'number' is not assignable to type 'string'");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
