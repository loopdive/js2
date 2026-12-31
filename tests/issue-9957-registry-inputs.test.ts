// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const workflow = readFileSync(new URL("../.github/workflows/publish-npm.yml", import.meta.url), "utf8");
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "js2-release-"));
  scratch.push(dir);
  mkdirSync(join(dir, "packages/js2wasm"), { recursive: true });
  for (const path of ["package.json", "jsr.json"]) writeFileSync(join(dir, path), JSON.stringify({ version: "1.2.3" }));
  writeFileSync(
    join(dir, "packages/js2wasm/package.json"),
    JSON.stringify({ version: "1.2.3", dependencies: { "@loopdive/js2": "1.2.3" } }),
  );
  return dir;
}

function job(name: string) {
  const block = workflow.split("\n  " + name + ":\n")[1]?.split(/\n {2}[\w-]+:\n/)[0];
  if (!block) throw new Error("Missing publish job " + name);
  return block;
}

describe("release authority and package evidence", () => {
  it("uses the same version gate on a preview, a tag and a manual recovery", () => {
    const dir = fixture();
    const versionCheck = job("verify-version").split("run: |\n")[1]!;
    expect(versionCheck).not.toContain("npm publish");
    const run = (type: string, ref: string) =>
      spawnSync("bash", ["-eo", "pipefail", "-c", versionCheck], {
        cwd: dir,
        env: { PATH: process.env.PATH, GITHUB_REF_TYPE: type, GITHUB_REF_NAME: ref },
        encoding: "utf8",
      });
    expect(run("branch", "main").status).toBe(0);
    expect(run("tag", "v1.2.3").status).toBe(0);
    expect(run("tag", "v1.2.4").status).toBe(1);
    writeFileSync(join(dir, "jsr.json"), JSON.stringify({ version: "1.2.2" }));
    expect(run("branch", "main").status).toBe(1);
    writeFileSync(join(dir, "jsr.json"), JSON.stringify({ version: "1.2.3" }));
    writeFileSync(
      join(dir, "packages/js2wasm/package.json"),
      JSON.stringify({ version: "1.2.2", dependencies: { "@loopdive/js2": "1.2.3" } }),
    );
    expect(run("tag", "v1.2.3").status).toBe(1);
    for (const file of ["package.json", "jsr.json", "packages/js2wasm/package.json"]) {
      writeFileSync(join(dir, file), JSON.stringify({ dependencies: {} }));
    }
    expect(run("branch", "main").status).toBe(1);
  });

  it("keeps dry runs read-only and requires positive publish intent", () => {
    expect(workflow.split("\njobs:")[0]).not.toContain("id-token:");
    expect(workflow.match(/id-token: write/g)).toHaveLength(1);
    const preview = job("preview");
    expect(preview).toContain("inputs.dry-run == 'true'");
    expect(preview).toContain("pnpm run prepublishOnly");
    expect(preview).toContain("npm pack --dry-run");
    for (const name of ["verify-version", "preview", "publish-github-release"]) {
      expect(job(name)).not.toMatch(/id-token: write|permissions: \*registry|npm publish|jsr@.* publish|\*archive/);
    }
    for (const name of ["publish-npm", "publish-npm-proxy", "publish-jsr"]) {
      const section = job(name);
      expect(section).toContain("needs: verify-version");
      expect(section).toMatch(/permissions: [*&]registry/);
      expect(section).toMatch(/^ {4}if: (\*npm-release|.*inputs.dry-run == 'false')/m);
      expect(section).not.toMatch(/^ {4}if: .*always\(/m);
    }
    expect(job("publish-npm")).toContain("inputs.target == 'all'");
    expect(job("publish-npm")).toContain("pnpm run prepublishOnly");
    expect(job("publish-npm")).toContain('npm publish "$file"');
    for (const line of workflow.match(/uses: .*/g) ?? []) expect(line).toMatch(/@[a-f0-9]{40}\b/);
    expect(workflow).toMatch(/NPM_VERSION: "\d+\.\d+\.\d+"/);
    expect(workflow).toMatch(/JSR_VERSION: "\d+\.\d+\.\d+"/);
  });

  it("fingerprints published JSR inputs independently of unused files", () => {
    const dir = fixture();
    for (const file of ["README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]) writeFileSync(join(dir, file), file);
    mkdirSync(join(dir, "dist"));
    const script = fileURLToPath(new URL("../scripts/check-jsr-package-budget.mjs", import.meta.url));
    const summary = join(dir, "summary");
    const digest = () => {
      writeFileSync(summary, "");
      const run = spawnSync(process.execPath, [script], { cwd: dir, env: { GITHUB_STEP_SUMMARY: summary } });
      expect(run.status).toBe(0);
      const hash = readFileSync(summary, "utf8").match(/[a-f0-9]{64}/)?.[0];
      expect(hash).toBeDefined();
      return hash;
    };
    writeFileSync(join(dir, "dist/index.js"), "export const v=1");
    const before = digest();
    writeFileSync(join(dir, "dist/ignore.map"), "unused");
    expect(digest()).toBe(before);
    writeFileSync(join(dir, "dist/index.js"), "export const v=2");
    const updated = digest();
    expect(updated).not.toBe(before);
    writeFileSync(join(dir, "THIRD_PARTY_NOTICES.md"), "updated notices");
    expect(digest()).not.toBe(updated);
  });
});
