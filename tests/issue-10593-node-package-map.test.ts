// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { withPackageMap } from "../scripts/node-tests/package-map.mts";
import { nodeCommands } from "../scripts/node-tests/wasi-command.mts";
import { resolveProject } from "../src/project-resolution.js";
import { ModuleResolver } from "../src/resolve.js";
import { runCommand } from "../src/threads.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-map-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function source(name: string, text: string) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
const main = source(
  "app/main.cjs",
  `
const value = require("@scope/alias");
const lib = require("@scope/alias/lib");
if (value !== 41 || lib.default !== 42 || !lib.__esModule) throw Error("wrong package or namespace");
if (require.resolve("@scope/alias") !== "/pkg/c.cjs") throw Error("wrong resolve");
process.exitCode = 17;
`,
);
const cjs = source("pkg/c.cjs", "module.exports = 41;");
const esm = source("pkg/e.mjs", "export default 42;");
source(
  "pkg/package.json",
  JSON.stringify({ exports: { ".": { require: "./c.cjs", import: "./e.mjs" }, "./lib": "./e.mjs" } }),
);
const installed = source("app/node_modules/other/index.js", "throw Error('wrong dependency');");
const map = source(
  "map.json",
  JSON.stringify({
    packages: {
      app: { url: "./app", dependencies: { "@scope/alias": "lib", missing: "unknown" } },
      lib: { url: "./pkg" },
    },
  }),
);
const supported = process.allowedNodeEnvironmentFlags.has("--experimental-package-map");

it("shares physical request keys and keeps mapped misses out of installed packages", () => {
  const seen: string[] = [];
  const resolver = new ModuleResolver(root, {
    resolve: {
      packageMap(id, parent, edge) {
        expect(parent).toBe(main);
        seen.push(edge + " " + id);
        if (id === "other") return null;
        return edge === "require" ? cjs : esm;
      },
    },
  });
  expect(resolver.lookupRequire("@scope/alias", main, [])).toBe(cjs);
  expect(resolver.resolveRequireInModule("@scope/alias", main)).toBe(cjs);
  expect(resolver.resolve("@scope/alias", main, "esm-import")).toBe(esm);
  expect(resolver.resolveRequireInModule("other", main)).toBeNull();
  expect(resolver.lookupRequire("other", main)).toBeNull();
  expect(new ModuleResolver(root).lookupRequire("other", main)).toBe(installed);
  expect(resolver.lookupRequire("../pkg/c.cjs", main)).toBe(cjs);
  for (const id of ["fs", "node:path", "#unmapped"]) resolver.lookupRequire(id, main);
  expect(seen).toEqual(["require @scope/alias", "import @scope/alias", "require other"]);
});

it("keeps a namespace and its default export for ordinary command entries too", async () => {
  const entry = source("local.cjs", `const lib = require("./pkg/e.mjs"); process.exitCode = lib.default;`);
  for (const { binary, command } of await nodeCommands(root, entry, [])) expect(runCommand(binary, command)).toBe(42);
});

it.skipIf(supported)("reports an unsupported host before building any commands", async () => {
  await expect(nodeCommands(root, main, [], "map.json")).rejects.toThrow("--experimental-package-map");
});

it.skipIf(!supported)("uses the native map without executing the package or changing the host loader", async () => {
  await withPackageMap(map, async (lookup) => {
    expect(lookup("@scope/alias", main, "require")).toBe(cjs);
    expect(lookup("@scope/alias", main, "import")).toBe(esm);
    expect(lookup("other", main, "require")).toBeNull();
    expect(() => lookup("missing", main, "require")).toThrow("ERR_PACKAGE_MAP_KEY_NOT_FOUND");
    expect(() => lookup("@scope/alias/private", main, "require")).toThrow("ERR_PACKAGE_PATH_NOT_EXPORTED");
    expect(() => lookup("other", join(root, "outside.js"), "require")).toThrow("ERR_PACKAGE_MAP_EXTERNAL_FILE");
    expect(new ModuleResolver(root).lookupRequire("other", main)).toBe(installed);
  });
  const bad = source("invalid.json", "{");
  await withPackageMap(bad, async (packageMap) => {
    const project = resolveProject(main, {
      target: "standalone",
      platform: "node",
      environment: "wasi",
      resolve: { projectRoot: root, packageMap },
    });
    expect(project.failures[0]?.message).toContain("ERR_PACKAGE_MAP_INVALID");
    expect(project.options?.resolve?.packageMap).toBeUndefined();
  });
});

it.skipIf(!supported)("links a mapped conditional export and its ES subpath on both backends", async () => {
  const commands = await nodeCommands(root, main, [], "map.json");
  expect(commands.map(({ target }) => target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of commands) expect(runCommand(binary, command)).toBe(17);
});
