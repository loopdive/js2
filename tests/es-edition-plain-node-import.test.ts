import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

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
});
