#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9316) Builds `js2`, one executable file that runs JavaScript files, for the platform this runs on: Node itself with
// the started compiler in it (https://nodejs.org/api/single-executable-applications.html).
//
//   node scripts/build-js2-executable.mjs [output file, default dist/js2]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { tsImport } from "tsx/esm/api";
import { wholeRealmLibraries } from "./test262-whole-library.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(ROOT, "dist", "js2"));
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 25 || (major === 25 && minor < 5)) {
  throw new Error(`Node 25.5 or newer is needed for --build-sea, this is ${process.version}`);
}

const libraries = await wholeRealmLibraries({
  ...(await tsImport("../src/compiler/temporal-library.ts", import.meta.url)),
  ...(await tsImport("../src/compiler/intl-library.ts", import.meta.url)),
});
const { compileRealmLibrary } = await tsImport("../src/test262/compile-realm-library.ts", import.meta.url);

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
    external: ["binaryen", "typescript", "typescript7", "typescript7/*"],
    define: {
      JS2_VERSION: JSON.stringify(process.env.JS2_BUILD_VERSION ?? version),
      REALM_LIBRARIES: JSON.stringify(libraries.map(({ library }) => library)),
      "import.meta.url": "__fileUrl",
    },
    banner: { js: 'const __fileUrl = require("node:url").pathToFileURL(__filename).href;' },
    logLevel: "warning",
  });
  mkdirSync(dirname(output), { recursive: true });
  const assets = {};
  for (const { library, text } of libraries) {
    assets[library.name] = join(work, `${library.name}.wasm`);
    writeFileSync(assets[library.name], await compileRealmLibrary(text));
  }
  const config = join(work, "sea.json");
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
  const printed = execFileSync(output, [program], { cwd: work, env: {}, encoding: "utf8" });
  if (printed !== "symbol1\n") throw new Error(`the executable does not run a program: ${printed}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`${output} (${execFileSync(output, ["--version"], { encoding: "utf8" }).trim()})`);
