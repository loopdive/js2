import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { pruneNodeModules } from "../scripts/node/prune-node-modules.mjs";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

const entry = (name: string) => `${name.replace("/", "+")}@1.0.0`;

/**
 * A pnpm install: a store folder per package that links what it needs, the hoisted links to all of them, and `direct`
 * linked at the top. A needed package without an own entry is an optional one of another platform.
 */
function install(dependencies: Record<string, string[]>, direct: string[]) {
  root = mkdtempSync(join(tmpdir(), "prune-node-modules-"));
  const modules = join(root, "node_modules");
  const home = (name: string) => join(modules, ".pnpm", entry(name), "node_modules", name);
  const link = (from: string, name: string) => {
    mkdirSync(dirname(from), { recursive: true });
    symlinkSync(home(name), from);
  };
  for (const name of Object.keys(dependencies)) mkdirSync(home(name), { recursive: true });
  for (const [name, needs] of Object.entries(dependencies))
    for (const need of needs) link(join(modules, ".pnpm", entry(name), "node_modules", need), need);
  for (const name of Object.keys(dependencies)) link(join(modules, ".pnpm", "node_modules", name), name);
  for (const name of direct) link(join(modules, name), name);
  return modules;
}

describe("#8931 node_modules reduced to the packages a test262 runner needs", () => {
  it("keeps a package with everything it needs, and drops the rest with its links", () => {
    const modules = install(
      { runner: ["@scope/core", "absent-optional"], "@scope/core": ["leaf", "runner"], leaf: [], editor: ["leaf"] },
      ["runner", "editor"],
    );
    pruneNodeModules(root, ["runner"]);
    const kept = ["@scope/core", "leaf", "runner"];
    expect(readdirSync(join(modules, ".pnpm")).sort()).toEqual([...kept.map(entry), "node_modules"].sort());
    expect(kept.every((name) => existsSync(join(modules, ".pnpm", "node_modules", name)))).toBe(true);
    expect(existsSync(join(modules, ".pnpm", "node_modules", "editor"))).toBe(false);
    expect(existsSync(join(modules, "runner"))).toBe(true);
    expect(readdirSync(modules).sort()).toEqual([".pnpm", "runner"]);
  });

  it("fails on a package that is not installed", () => {
    install({ runner: [] }, ["runner"]);
    expect(() => pruneNodeModules(root, ["runner", "missing"])).toThrow(/ENOENT/);
  });
});
