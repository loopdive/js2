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
  it("loads the edition classifier without a TypeScript loader", () => {
    const result = plainNode("--input-type=module", "-e", 'await import("./scripts/lib/es-edition.mjs")');
    expect(result.status, result.stderr).toBe(0);
  });

  it("reaches the merger's argument check before writing reports", () => {
    const result = plainNode("scripts/merge-npm-compat-partials.mjs");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Error: usage: merge-npm-compat-partials.mjs <partial-directory>");
  });
});
