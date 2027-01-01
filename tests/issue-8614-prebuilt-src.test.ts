// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8614 — the prebuilt copy of the sources that the vitest suites load: what a test may rely on in it, and that it
// never serves an outdated file.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prebuildSrc, prebuiltSrc, testsOnSource } from "../scripts/lib/prebuilt-src.mjs";
import { scratchPackages } from "./helpers/scratch-packages.js";

const require = createRequire(import.meta.url);
let root: string;

const source = (name: string, text: string) => writeFileSync(join(root, "src", name), text);
const load = (name: string) => {
  const path = join(root, ".test-src/src", name);
  delete require.cache[path];
  return require(path);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "prebuilt-src-"));
  mkdirSync(join(root, "src", "inner"), { recursive: true });
  source("inner/value.ts", "export const value = (): number => 1;\n");
  source("main.ts", 'import { value } from "./inner/value.js";\nexport const twice = (): number => 2 * value();\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("prebuilt src", () => {
  it("keeps one instance per module, so a spy on an export reaches the module's importers", async () => {
    await prebuildSrc(root);
    const main = load("main.js");
    const spy = vi.spyOn(require(join(root, ".test-src/src/inner/value.js")), "value").mockReturnValue(21);
    expect(main.twice()).toBe(42);
    spy.mockRestore();
    expect(main.twice()).toBe(2);
  });

  it("lets a spy replace a re-exported name", async () => {
    source("barrel.ts", 'export * from "./inner/value.js";\n');
    await prebuildSrc(root);
    const barrel = load("barrel.js");
    vi.spyOn(barrel, "value").mockReturnValue(3);
    expect(barrel.value()).toBe(3);
  });

  it("gives import.meta.url the source file's URL", async () => {
    source("inner/url.ts", "export const url = import.meta.url;\n");
    await prebuildSrc(root);
    expect(load("inner/url.js").url).toBe(pathToFileURL(join(root, "src/inner/url.ts")).href);
  });

  it("rebuilds exactly the changed sources and drops the output of a deleted one", async () => {
    expect((await prebuildSrc(root)).rebuilt.sort()).toEqual(["src/inner/value.ts", "src/main.ts"]);
    expect((await prebuildSrc(root)).rebuilt).toEqual([]);
    source("inner/value.ts", "export const value = (): number => 5;\n");
    expect((await prebuildSrc(root)).rebuilt).toEqual(["src/inner/value.ts"]);
    rmSync(join(root, "src/main.ts"));
    expect((await prebuildSrc(root)).names).toEqual(["src/inner/value.ts"]);
    expect(existsSync(join(root, ".test-src/src/main.js"))).toBe(false);
  });

  it("redirects a test's imports of src/, also the ones only the project root resolves", async () => {
    const plugin = prebuiltSrc(root);
    await plugin.configResolved({});
    const importer = join(root, "tests", "a.test.ts");
    const main = join(root, ".test-src/src/main.js");
    expect(plugin.resolveId("../src/main.js", importer)).toBe(main);
    expect(plugin.resolveId("./src/main.js", importer)).toBe(main);
    expect(plugin.resolveId("../src/main", importer)).toBe(main);
    expect(plugin.resolveId("./helper.js", importer)).toBe(null);
    expect(plugin.resolveId("./inner/value.js", join(root, "src", "main.ts"))).toBe(null);
  });

  // #10820: `src/` imports a package's file by its path, and a package imports `src/` by its name.
  it("prebuilds a package beside src/, and both meet the same instance of a module", async () => {
    const { file, packageAt } = scratchPackages(root);
    packageAt("src", { name: "@scratch/rest", exports: { "./inner/*.js": "./inner/*.ts" } });
    packageAt("packages/leaf", { name: "@scratch/leaf", exports: { "./*.js": "./src/*.ts" } });
    file(
      "packages/leaf/src/thrice.ts",
      'import { value } from "@scratch/rest/inner/value.js";\nexport const thrice = (): number => 3 * value();\n',
    );
    const both = 'import { thrice } from "../packages/leaf/src/thrice.js";\nimport { twice } from "./main.js";\n';
    source("both.ts", `${both}export const sum = (): number => thrice() + twice();\n`);

    const plugin = prebuiltSrc(root);
    await plugin.configResolved({});
    const thrice = join(root, ".test-src/packages/leaf/src/thrice.js");
    expect(plugin.resolveId("../packages/leaf/src/thrice.js", join(root, "tests", "a.test.ts"))).toBe(thrice);
    expect(plugin.resolveId("./thrice.js", join(root, "packages/leaf/src/other.ts"))).toBe(null);
    expect(load("both.js").sum()).toBe(5);
    vi.spyOn(require(join(root, ".test-src/src/inner/value.js")), "value").mockReturnValue(2);
    expect(load("both.js").sum()).toBe(10);
    // The package's manifest is repeated, so a module that it does not export stays out of reach by name.
    const fromLeaf = createRequire(thrice);
    expect(() => fromLeaf("@scratch/rest/main.js")).toThrow(/not defined by "exports"/);
    expect(fromLeaf("@scratch/rest/inner/value.js").value()).toBe(2);
  });

  it("leaves test files that mock modules on the sources", () => {
    mkdirSync(join(root, "tests"));
    writeFileSync(join(root, "tests/plain.test.ts"), 'vi.spyOn(module, "name");\n');
    // Spelled apart: written out, the call would put this file itself on the sources.
    writeFileSync(join(root, "tests/mocking.test.ts"), `vi.${"mock"}("../src/main.js");\n`);
    expect(testsOnSource(root)).toEqual(["tests/mocking.test.ts"]);
  });

  // Node's module cache outlives a test file, so files may not share a process, not even when CI asks for a single fork.
  it("gives each test file fresh modules in a single-fork run", () => {
    const vitest = [require.resolve("vitest/vitest.mjs"), "run", "tests/issue-8614-isolation/"];
    const run = spawnSync(
      process.execPath,
      [...vitest, "--pool=forks", "--poolOptions.forks.singleFork=true", "--no-file-parallelism"],
      { cwd: join(import.meta.dirname, ".."), encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } },
    );
    expect(run.stdout + run.stderr).toMatch(/Test Files {2}2 passed/);
  }, 120_000);
});
