import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { validateNpmCompatPromotion } from "../scripts/check-npm-compat-promotion.mjs";

// npm-compat-promote.yml runs from source. An inherited loader could hide a missing .js target.
function plainNode(...args: string[]) {
  return spawnSync(process.execPath, args, {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, NODE_OPTIONS: "" },
    encoding: "utf8",
  });
}

describe("npm report promotion under plain Node", () => {
  it("classifies source without a TypeScript loader", () => {
    const result = plainNode(
      "--input-type=module",
      "-e",
      'import { classifySource } from "./scripts/lib/es-edition.mjs"; console.log(classifySource("a?.b").required)',
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("2020");
  });

  it("reaches the merger's argument check before writing reports", () => {
    const result = plainNode("scripts/merge-npm-compat-partials.mjs");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Error: usage: merge-npm-compat-partials.mjs <partial-directory>");
  });

  it("assembles a worker report and validates the three published files and their mirrors", () => {
    // Keep git rev-parse on this checkout but give the CLI its own output tree.
    mkdirSync(".tmp", { recursive: true });
    const root = mkdtempSync(resolve(".tmp/npm-assembly-"));
    try {
      const script = "scripts/merge-npm-compat-partials.mjs";
      mkdirSync(join(root, "scripts"));
      copyFileSync(script, join(root, script));
      symlinkSync(resolve("scripts/lib"), join(root, "scripts/lib"), "junction");
      const input = join(root, "partials");
      mkdirSync(input);
      const nativeDynamic = { status: "measured", placement: "native", wasmUs: 2, nodeUs: 3, ratio: 1.5 };
      const acorn = { name: "acorn", compile: { success: true }, perf: { lanes: { nativeDynamic } } };
      writeFileSync(join(input, "acorn.json"), JSON.stringify({ packages: [acorn] }));

      const result = plainNode(join(root, script), input);
      expect(result.status, result.stderr).toBe(0);
      expect(validateNpmCompatPromotion(root)).toMatchObject({ perfCount: 1 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
