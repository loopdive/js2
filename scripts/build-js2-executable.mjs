#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9316) Builds `js2`, one executable file that runs JavaScript files, for the platform this runs on: Node itself with
// the started compiler in it (https://nodejs.org/api/single-executable-applications.html).
//
//   node scripts/build-js2-executable.mjs [output file, default dist/js2]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { inlineRealmLibraries } from "./lib/inline-realm-libraries.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(ROOT, "dist", "js2"));
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 25 || (major === 25 && minor < 5)) {
  throw new Error(`Node 25.5 or newer is needed for --build-sea, this is ${process.version}`);
}

/**
 * What the compiler imports of the old path, by the importing file. The executable compiles on the IR path only: the old
 * path cannot start while Node stores the program, and its eight megabytes would be loaded at every start.
 */
const OLD_PATH = {
  "test262/test262-prepared-entry.ts": { "../index.js": ["compile", "compileMulti", "createIncrementalCompiler"] },
  "compiler.ts": {
    "./codegen/index.js": ["generateModule", "generateMultiModule"],
    "./codegen/expressions.js": ["resetCompileDepth"],
    "./codegen/shared.js": ["assertCodegenRegistrationsComplete"],
  },
};

const withoutOldPath = {
  name: "without-old-path",
  setup(buildApi) {
    buildApi.onResolve({ filter: /^\.\.?\/(index|codegen\/\w+)\.js$/ }, ({ importer, path }) => {
      const names = OLD_PATH[relative(join(ROOT, "src"), importer).replaceAll("\\", "/")]?.[path];
      return names && { path, namespace: "without-old-path", pluginData: names };
    });
    buildApi.onLoad({ filter: /.*/, namespace: "without-old-path" }, ({ pluginData: names }) => ({
      contents: names
        .map((name) => `export const ${name} = () => { throw new Error("js2 runs programs on the IR path only"); };`)
        .join("\n"),
    }));
  },
};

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

const libraryFolder = join(ROOT, "node_modules", "typescript", "lib");
const typescriptLibrary = Object.fromEntries(
  readdirSync(libraryFolder)
    .filter((name) => /^lib\.es.*\.d\.ts$/.test(name))
    .map((name) => [name, readFileSync(join(libraryFolder, name), "utf8")]),
);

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
    external: ["binaryen", "typescript7", "typescript7/*"],
    plugins: [inlineRealmLibraries, withoutOldPath],
    define: {
      JS2_VERSION: JSON.stringify(process.env.JS2_BUILD_VERSION ?? version),
      TYPESCRIPT_LIBRARY: JSON.stringify(typescriptLibrary),
      "import.meta.url": "__fileUrl",
    },
    banner: { js: 'const __fileUrl = require("node:url").pathToFileURL(__filename).href;' },
    logLevel: "warning",
  });
  const libraries = join(work, "libraries");
  compileLibraries(libraries);
  const machineCode = join(work, "machine-code.node");
  buildAddon(join(ROOT, "scripts/machine-code.cc"), machineCode);
  mkdirSync(dirname(output), { recursive: true });
  const config = join(work, "sea.json");
  const assets = { "machine-code.node": machineCode };
  // A program that makes objects shall not wait for the collector at every megabyte, where V8 starts.
  const execArgv = ["--min-semi-space-size=16"];
  writeFileSync(
    config,
    JSON.stringify({ main, output, assets, execArgv, useSnapshot: true, disableExperimentalSEAWarning: true }),
  );
  const env = { ...process.env, JS2_COMPILED_LIBRARIES: libraries };
  execFileSync(process.execPath, ["--build-sea", config], { env, stdio: "inherit" });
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
