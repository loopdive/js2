#!/usr/bin/env node
// (#11020) Writes website/public/npm-package-parents.json: which packages of the npm page others bring along, and which one
// does. `npm` resolves the dependencies of all listed packages, and of a few more that many projects install, into one lock
// file. A package is a subpackage when another one of these needs it, directly or through others.
//
// Run it when the page lists a new package: pnpm run refresh:npm-parents
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const packagesOf = (file) => JSON.parse(readFileSync(join(ROOT, "benchmarks/results", file), "utf8")).packages;

/** Popular packages that are not on the page, but bring along some that are. */
const ALSO_INSTALLED = ["express", "rxjs", "vue", "socket.io", "winston", "prop-types"];

function lockOf(dependencies) {
  const folder = mkdtempSync(join(tmpdir(), "npm-parents-"));
  try {
    writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "parents", version: "1.0.0", dependencies }));
    const options = ["--package-lock-only", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund"];
    execFileSync("npm", ["install", ...options], { cwd: folder, stdio: ["ignore", "ignore", "inherit"] });
    return JSON.parse(readFileSync(join(folder, "package-lock.json"), "utf8")).packages;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const nameIn = (path) => path.split("node_modules/").at(-1);

/** Where the package at `path` finds `name`: in its own folder, or in the nearest one above. */
function resolve(lock, path, name) {
  for (let folder = path; ; folder = folder.slice(0, Math.max(0, folder.lastIndexOf("/node_modules/")))) {
    const found = `${folder && `${folder}/`}node_modules/${name}`;
    if (lock[found]) return found;
    if (!folder) return null;
  }
}

/** The names of all packages that `root` needs, directly or through others. */
function neededBy(lock, root) {
  const seen = new Set([`node_modules/${root}`]);
  for (const path of seen) {
    for (const name of Object.keys(lock[path].dependencies ?? {})) {
      const found = resolve(lock, path, name);
      if (found) seen.add(found);
    }
  }
  return new Set([...seen].map(nameIn).filter((name) => name !== root));
}

// The page's own packages come first and by popularity, so that they are the ones named.
const listed = [...packagesOf("npm-compat.json"), ...packagesOf("npm-sample-calls.json")];
const dependencies = {
  ...Object.fromEntries(ALSO_INSTALLED.map((name) => [name, "latest"])),
  ...Object.fromEntries(listed.reverse().map(({ name, version }) => [name, version])),
};
const lock = lockOf(dependencies);
const needs = new Map(
  [...new Set([...listed.reverse().map(({ name }) => name), ...ALSO_INSTALLED])].map((name) => [
    name,
    neededBy(lock, name),
  ]),
);
const needed = new Set([...needs.values()].flatMap((names) => [...names]));
const parents = {};
for (const [root, names] of needs) {
  if (needed.has(root)) continue;
  for (const name of names) if (needs.has(name)) parents[name] ??= root;
}
const sorted = Object.fromEntries(Object.entries(parents).sort(([left], [right]) => (left < right ? -1 : 1)));
writeFileSync(join(ROOT, "website/public/npm-package-parents.json"), `${JSON.stringify(sorted, null, 2)}\n`);
console.log(`${Object.keys(sorted).length} of ${needs.size - ALSO_INSTALLED.length} packages come with another one`);
