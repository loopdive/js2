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
import { inlineRealmLibraries } from "./lib/inline-realm-libraries.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(ROOT, "dist", "js2"));
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 25 || (major === 25 && minor < 5)) {
  throw new Error(`Node 25.5 or newer is needed for --build-sea, this is ${process.version}`);
}

/** The executable compiles on the IR path only, and the old path cannot start while Node stores the program. */
const withoutOldPath = {
  name: "without-old-path",
  setup(buildApi) {
    buildApi.onResolve({ filter: /^\.\.\/index\.js$/ }, ({ importer }) =>
      /[\\/]src[\\/]test262[\\/]test262-prepared-entry\.ts$/.test(importer)
        ? { path: "old-path", namespace: "without-old-path" }
        : undefined,
    );
    buildApi.onLoad({ filter: /.*/, namespace: "without-old-path" }, () => ({
      contents: ["compile", "compileMulti", "createIncrementalCompiler"]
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
  const machineCode = join(work, "machine-code.node");
  buildAddon(join(ROOT, "src/run/machine-code.cc"), machineCode);
  mkdirSync(dirname(output), { recursive: true });
  const config = join(work, "sea.json");
  const assets = { "machine-code.node": machineCode };
  writeFileSync(
    config,
    JSON.stringify({ main, output, assets, useSnapshot: true, disableExperimentalSEAWarning: true }),
  );
  execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
  // macOS runs no executable whose signature does not match its content.
  if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", output], { stdio: "inherit" });
  // Away from this checkout and its environment, as on another machine.
  const program = join(work, "check.js");
  writeFileSync(program, "console.log(typeof Symbol.iterator + new Map([[1, 2]]).size);");
  const env = { XDG_CACHE_HOME: work };
  for (const options of [[], ["--cache"], ["--cache"]]) {
    const printed = execFileSync(output, [...options, program], { cwd: work, env, encoding: "utf8" });
    if (printed !== "symbol1\n") throw new Error(`the executable does not run a program: ${printed}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`${output} (${execFileSync(output, ["--version"], { encoding: "utf8" }).trim()})`);
