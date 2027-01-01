// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8614) The compiler's sources as plain CommonJS files in `.test-src/`, for the vitest suites. Vite transforms the
// ~2,500 compiler sources again in every run (25 s before the first test) and vite-node evaluates them again in every
// fork; esbuild writes them all in 3 s and Node loads them itself.
//
// One output per source, not a bundle: tests import internal modules, and they must meet the same module instances the
// compiler uses. CommonJS, not ES modules: `vi.spyOn(namespace, "export")` needs configurable exports.
//
// `.test-src/` repeats the repository's layout (#10820): `src/x.ts` is `.test-src/src/x.js`, a package's
// `packages/p/src/x.ts` is `.test-src/packages/p/src/x.js`, and the links that name the packages are there too. So a
// prebuilt file finds what it imports the way its source does, by path or by a package's name.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { build, version as esbuildVersion } from "esbuild";
import { PACKAGE_LINKS, sourceFolders, workspacePackages } from "./workspace-packages.mjs";

const OUT_DIR = ".test-src";

/** The CLI entry awaits at top level, which CommonJS cannot; tests run it as a process of its own. */
const NOT_PREBUILT = new Set(["src/cli.ts"]);

/** `import.meta.url` stays the URL of the source file, so paths derived from it do not depend on `.test-src/`. */
const banner = (root) =>
  `"use strict"; const __sourceUrl = require("node:url").pathToFileURL(__filename.replace(${JSON.stringify(
    join(root, OUT_DIR) + sep,
  )}, () => ${JSON.stringify(resolve(root) + sep)}).replace(/\\.js$/, ".ts")).href;`;

const esbuildOptions = (root) => ({
  outbase: root,
  outdir: join(root, OUT_DIR),
  format: "cjs",
  platform: "node",
  target: "node22",
  sourcemap: "linked",
  sourcesContent: false,
  define: { "import.meta.url": "__sourceUrl" },
  banner: { js: banner(root) },
  logLevel: "error",
  write: false,
});

/** esbuild's export helpers define non-configurable getters, which a spy cannot replace. */
const withConfigurableExports = (code) =>
  code
    .replace("{ get: all[name], enumerable: true }", "{ get: all[name], enumerable: true, configurable: true }")
    .replace("|| desc.enumerable });", "|| desc.enumerable, configurable: true });");

/** A concurrent vitest run in the same checkout meets whole files and links only: `write` makes it beside its place. */
function atomically(path, write) {
  const temporary = `${path}.${process.pid}`;
  write(temporary);
  renameSync(temporary, path);
}
const writeAtomically = (path, text) => atomically(path, (temporary) => writeFileSync(temporary, text));

/** The sources by their paths below the root, each with the hash of its text. */
function sourceHashes(root) {
  const hashes = {};
  for (const folder of sourceFolders(root)) {
    for (const file of readdirSync(join(root, folder), { recursive: true })) {
      const name = `${folder}/${file.split(sep).join("/")}`;
      if (!/\.[jt]s$/.test(name) || name.endsWith(".d.ts") || NOT_PREBUILT.has(name)) continue;
      hashes[name] = createHash("sha256")
        .update(readFileSync(join(root, name)))
        .digest("hex");
    }
  }
  return hashes;
}

/**
 * What lets a prebuilt file import a package by its name, as its source does: the link that names the package, and
 * beside the package's prebuilt files a manifest whose exports lead to them.
 */
function writePackages(root, packages) {
  const out = join(root, OUT_DIR);
  for (const { name, folder, modules, exports } of packages) {
    const targets = exports.map((key) => [key, `./${posix.join(posix.relative(folder, modules), key.slice(2))}`]);
    mkdirSync(join(out, folder), { recursive: true });
    writeAtomically(
      join(out, folder, "package.json"),
      `${JSON.stringify({ type: "commonjs", exports: Object.fromEntries(targets) })}\n`,
    );
    const link = join(out, PACKAGE_LINKS, name);
    mkdirSync(dirname(link), { recursive: true });
    atomically(link, (temporary) => symlinkSync(join(out, folder), temporary));
  }
}

function readManifest(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { files: {} };
  }
}

/** Bring `.test-src/` up to date with the sources; returns the names it now holds and the ones it rebuilt. */
export async function prebuildSrc(root) {
  const out = join(root, OUT_DIR);
  const manifestPath = join(out, "manifest.json");
  const options = esbuildOptions(root);
  const packages = workspacePackages(root);
  const toolchain = createHash("sha256")
    .update(JSON.stringify([esbuildVersion, options, packages, readFileSync(new URL(import.meta.url), "utf8")]))
    .digest("hex");
  const previous = readManifest(manifestPath);
  const reusable = previous.toolchain === toolchain ? previous.files : {};
  const files = sourceHashes(root);
  const names = Object.keys(files);
  const rebuilt = names.filter((name) => reusable[name] !== files[name]);
  const removed = Object.keys(previous.files).filter((name) => !(name in files));
  if (rebuilt.length === 0 && removed.length === 0) return { names, rebuilt };

  const { outputFiles } = await build({ ...options, entryPoints: rebuilt.map((name) => join(root, name)) });
  for (const directory of new Set([out, ...outputFiles.map((file) => dirname(file.path))])) {
    mkdirSync(directory, { recursive: true });
  }
  writeAtomically(join(out, "package.json"), '{ "type": "commonjs" }\n');
  writePackages(root, packages);
  for (const file of outputFiles) writeAtomically(file.path, withConfigurableExports(file.text));
  for (const name of removed) rmSync(join(out, name.replace(/\.ts$/, ".js")), { force: true });
  writeAtomically(manifestPath, JSON.stringify({ toolchain, files }));
  return { names, rebuilt };
}

/**
 * Test files that replace or re-evaluate modules through vitest. It can do that only for modules vite transforms, so
 * these files keep running on the sources themselves.
 */
export function testsOnSource(root) {
  return readdirSync(join(root, "tests"), { recursive: true })
    .map((name) => join("tests", name).split(sep).join("/"))
    .filter((name) => name.endsWith(".test.ts") && !name.includes("node_modules/"))
    .filter((name) => /\bvi\.(mock|doMock|resetModules)\(/.test(readFileSync(join(root, name), "utf8")));
}

/** Vite plugin: an import of a source from outside the sources resolves to its prebuilt file. */
export function prebuiltSrc(root) {
  const sources = sourceFolders(root).map((folder) => join(root, folder) + sep);
  let prebuilt = new Set();
  return {
    name: "js2-prebuilt-src",
    enforce: "pre",
    async configResolved(config) {
      // Watch mode has to see edits, and coverage instruments what vite transforms.
      if (config.test?.watch || config.test?.coverage?.enabled) return;
      prebuilt = new Set((await prebuildSrc(root)).names);
    },
    resolveId(id, importer) {
      if (!importer || !id.startsWith(".") || sources.some((folder) => importer.startsWith(folder))) return null;
      // Some files in tests/ import "./src/x.js"; vite falls back to the project root for them.
      for (const base of [dirname(importer), root]) {
        const written = relative(root, resolve(base, id)).split(sep).join("/");
        const name = prebuilt.has(written) ? written : written.replace(/(\.[jt]s)?$/, ".ts");
        if (prebuilt.has(name)) return join(root, OUT_DIR, name.replace(/\.ts$/, ".js"));
      }
      return null;
    },
  };
}
