#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9316) Builds `js2`, one executable file that runs JavaScript files, for the platform this runs on: Node itself with
// the started compiler in it (https://nodejs.org/api/single-executable-applications.html).
//
//   node scripts/build-js2-executable.mjs [output file, default dist/js2]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(ROOT, "dist", "js2"));
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 25 || (major === 25 && minor < 5)) {
  throw new Error(`Node 25.5 or newer is needed for --build-sea, this is ${process.version}`);
}

/** With the headers that every download of Node has beside it. */
function buildAddon(source, addon) {
  const headers = resolve(process.execPath, "../../include/node");
  const platform = process.platform === "darwin" ? ["-undefined", "dynamic_lookup"] : [];
  const options = ["-std=c++20", "-O2", "-fPIC", "-shared", ...platform, `-I${headers}`];
  execFileSync(process.env.CXX ?? "c++", [...options, source, "-o", addon], { stdio: "inherit" });
}

/** Fills `folder` with what the executable carries compiled. */
function compileLibraries(folder) {
  const node = ["--max-old-space-size=6144", "--stack-size=4000", "--import", "tsx"];
  const script = join(ROOT, "scripts/compile-executable-libraries.mjs");
  execFileSync(process.execPath, [...node, script, folder], { cwd: ROOT, stdio: "inherit" });
}

const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "js2-executable-"));
try {
  const main = join(work, "main.cjs");
  await build({
    absWorkingDir: ROOT,
    entryPoints: ["scripts/js2-executable.mjs"],
    outfile: main,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: `node${major}`,
    // Not the names, which show in messages. The text is part of what every start loads.
    minifyWhitespace: true,
    minifySyntax: true,
    external: ["binaryen", "esbuild", "typescript", "typescript7", "typescript7/*"],
    define: {
      JS2_VERSION: JSON.stringify(process.env.JS2_BUILD_VERSION ?? version),
      "import.meta.url": "__fileUrl",
    },
    banner: { js: 'const __fileUrl = require("node:url").pathToFileURL(__filename).href;' },
    logLevel: "warning",
  });
  const parts = join(work, "assets");
  compileLibraries(parts);
  buildAddon(join(ROOT, "scripts/machine-code.cc"), join(parts, "machine-code"));
  const assets = Object.fromEntries(readdirSync(parts).map((name) => [name, join(parts, name)]));
  mkdirSync(dirname(output), { recursive: true });
  const config = join(work, "sea.json");
  // A program that makes objects shall not wait for the collector at every megabyte, where V8 starts.
  const execArgv = ["--min-semi-space-size=16"];
  writeFileSync(
    config,
    JSON.stringify({ main, output, assets, execArgv, useSnapshot: true, disableExperimentalSEAWarning: true }),
  );
  execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
  // macOS runs no executable whose signature does not match its content.
  if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", output], { stdio: "inherit" });
  // Away from this checkout and its environment, as on another machine.
  const program = join(work, "check.js");
  writeFileSync(program, "console.log(typeof Symbol.iterator + new Map([[1, 2]]).size);");
  const checked = { cwd: work, env: { XDG_CACHE_HOME: work }, encoding: "utf8" };
  for (const options of [[], ["--cache"], ["--cache"]]) {
    const printed = execFileSync(output, [...options, program], checked);
    if (printed !== "symbol1\n") throw new Error(`the executable does not run a program: ${printed}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`${output} (${execFileSync(output, ["--version"], { encoding: "utf8" }).trim()})`);
