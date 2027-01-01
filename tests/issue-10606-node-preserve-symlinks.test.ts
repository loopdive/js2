// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, expect, it } from "vitest";
import { nodeCommands } from "../scripts/node-tests/wasi-command.mts";
import { withNodeLoader } from "../scripts/node-tests/package-map.mts";
import { resolveProject } from "../src/project-resolution.js";
import { ModuleResolver } from "../src/resolve.js";
import { runCommand } from "../src/threads.js";
import { evalFlags, loaderFlags } from "../src/shared/contracts/eval-command.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-links-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(name: string, source: string) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  return file;
}
const original = write("real/dep.cjs", "module.exports = {filename:__filename};");
const app = write(
  "real/start.cjs",
  `
const first = require("../left.cjs");
const other = require("../right.cjs");
const file = require.resolve("../left.cjs");
if (!require.cache[file] || require.cache[file].exports !== first) throw Error("wrong cache");
if (file !== first.filename) throw Error("wrong filename");
process.exitCode = first === other ? 11 : 22;
`,
);
const alias = join(root, "entry.cjs");
symlinkSync("real/start.cjs", alias);
for (const name of ["left.cjs", "right.cjs"]) symlinkSync("real/dep.cjs", join(root, name));

it("keeps loader switches independent, including inside the eval vector", () => {
  expect(loaderFlags(["--preserve-symlinks-main", "--no-preserve-symlinks"], true)).toMatchObject({
    preserveSymlinksMain: true,
    preserveSymlinks: false,
  });
  expect(
    evalFlags(["--preserve-symlinks", "--experimental-package-map", "map.json", "-e", "--no-preserve-symlinks"]),
  ).toMatchObject({ preserveSymlinks: true, mapName: "map.json" });
});

it("resolves paths from the specified search directory without changing the host", async () => {
  const dep = write("pkg/index.js", "module.exports = 1;");
  const name = join(root, "search/node_modules/dep");
  mkdirSync(dirname(name), { recursive: true });
  symlinkSync("../../pkg", name, "dir");
  const lookup = (resolver: ModuleResolver) => resolver.lookupRequire("dep", app, [join(root, "search")]);
  await withNodeLoader(undefined, true, async (hooks) => {
    const resolver = new ModuleResolver(root, { resolve: hooks });
    expect(lookup(resolver)).toBe(join(name, "index.js"));
    expect(resolver.lookupRequire("absent", app)).toBeNull();
    expect(resolver.resolveRequire("../left.cjs", app)).toBe(join(root, "left.cjs"));
    expect(new ModuleResolver(root).resolveRequire("../left.cjs", app)).toBe(original);
  });
  expect(lookup(new ModuleResolver(root))).toBe(dep);
});

it("keeps a preserved main inside the physical project", async () => {
  const outside = join(root, "real", "escape.cjs");
  const destination = write("elsewhere.cjs", "throw Error('outside');");
  symlinkSync(destination, outside);
  const local = dirname(outside);
  expect(
    resolveProject(outside, { resolve: { projectRoot: local, preserveSymlinksMain: true } }).failures[0]?.message,
  ).toContain("projectRoot");
  await expect(nodeCommands(local, outside, [], undefined, { execArgv: ["--preserve-symlinks-main"] })).rejects.toThrow(
    "distinct",
  );
});

it("matches Node's cache aliases and logical main on both backends", { timeout: 180000 }, async () => {
  const main = write(
    "real/main.cjs",
    `
if (!process.argv[1].endsWith("/main.cjs") || process.argv[1].endsWith("/real/main.cjs")) throw Error("argv");
if (process.env.JS2_WASI_EXEC_ARGV !== undefined) throw Error("private flags");
process.exitCode = __filename.endsWith("/real/main.cjs") ? 31 : 32;
`,
  );
  symlinkSync(main, join(root, "main.cjs"));
  // No cache reads here. Relative requires rewritten as imports must still respect the loader flags.
  write("plain.cjs", 'process.exitCode = require("./real/dep.cjs") === require("./left.cjs") ? 11 : 22;');
  for (const [entry, execArgv, expected] of [
    ["plain.cjs", [], 11],
    ["plain.cjs", ["--preserve-symlinks"], 22],
    ["entry.cjs", [], 11],
    ["entry.cjs", ["--preserve-symlinks"], 22],
    ["main.cjs", ["--preserve-symlinks"], 31],
    ["main.cjs", ["--preserve-symlinks-main"], 32],
  ] as const) {
    const native = spawnSync(process.execPath, [...execArgv, join(root, entry)], { env: {} });
    expect(native.status).toBe(expected);
    const programs = await nodeCommands(root, entry, [], undefined, { execArgv });
    expect(programs.map((p) => p.target)).toEqual(["standalone", "linear"]);
    for (const { binary, command } of programs) {
      expect(command.args).toEqual(["/" + entry]);
      expect(runCommand(binary, command)).toBe(expected);
    }
  }
});
