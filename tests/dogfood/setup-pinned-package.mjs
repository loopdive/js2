import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const requireFromHere = createRequire(import.meta.url);
const manifestOf = (root) => JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

function sha1(buffer) {
  return createHash("sha1").update(buffer).digest("hex");
}

function pinMarkerMatches(markerPath, pin, name) {
  try {
    const marker = JSON.parse(readFileSync(markerPath, "utf-8"));
    return (
      marker.name === name &&
      marker.version === pin.version &&
      marker.shasum === pin.shasum &&
      marker.entryModule === pin.entryModule
    );
  } catch {
    return false;
  }
}

/**
 * Expose the installed package's real dependency directory to an extracted
 * tarball.  This matters for pnpm: the package itself is hoisted at
 * `node_modules/<name>`, while its private dependencies live beside it in the
 * store and are not visible from `tests/dogfood/.npm-compat/<name>/package`.
 * The compiler intentionally resolves imports from the fixture's filesystem,
 * so without this link jsdom/ESLint fail for a missing graph before their real
 * compiler frontier is measured.
 */
function resolveInstalledPackageRoot(name) {
  let installedEntry;
  try {
    // Prefer the package entry so this also works for packages whose exports
    // map intentionally blocks `name/package.json` (lit, hono, three, ...).
    installedEntry = requireFromHere.resolve(name);
  } catch {
    return null;
  }

  let directory = dirname(realpathSync(installedEntry));
  while (true) {
    try {
      const packageJson = manifestOf(directory);
      if (packageJson.name === name) return directory;
    } catch {
      // Keep walking toward the repository root; an entry can sit below the
      // package root in `lib/` or `dist/`.
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function wireInstalledDependencies(root, name, pin) {
  const installedRoot = resolveInstalledPackageRoot(name);
  if (!installedRoot) {
    // Some fixture-only packages are not installed as direct dependencies. A
    // self-contained package remains valid without an importer-context link.
    return null;
  }
  const installedPackage = manifestOf(installedRoot);
  if (installedPackage.name !== name || installedPackage.version !== pin.version) {
    throw new Error(
      `[dogfood] installed ${name} does not match the pinned package: ` +
        `${installedPackage.name}@${installedPackage.version} (expected ${name}@${pin.version})`,
    );
  }
  // In a flat npm tree this is `<project>/node_modules`; in pnpm it is the
  // package's importer directory (`.pnpm/<pkg>/node_modules`) containing the
  // dependency symlinks.  The package-local `node_modules` directory itself
  // may be empty in pnpm and is not the dependency graph we need.
  const installedNodeModules = dirname(installedRoot);
  if (!existsSync(installedNodeModules)) return null;

  const dependencyRoot = join(root, "node_modules");
  let dependencyStat = null;
  try {
    dependencyStat = lstatSync(dependencyRoot);
  } catch {
    // No existing link/directory; create the importer-context link below.
  }
  if (dependencyStat) {
    try {
      if (dependencyStat.isSymbolicLink() && realpathSync(dependencyRoot) === realpathSync(installedNodeModules)) {
        return dependencyRoot;
      }
    } catch {
      // Replace a broken stale link below.
    }
    // Never remove package contents: only a link created by this helper is
    // replaceable, and a real directory is left for the package to own.
    if (!dependencyStat.isSymbolicLink()) return null;
    rmSync(dependencyRoot, { recursive: true, force: true });
  }
  symlinkSync(installedNodeModules, dependencyRoot, "dir");
  return dependencyRoot;
}

export function loadPinnedPackagePin(here, pinFile) {
  return JSON.parse(readFileSync(join(here, pinFile), "utf-8"));
}

/** `linksInstalled`: whether the package finds its dependencies among those of this repository. */
export function setupPinnedPackage({
  here,
  name,
  pinFile,
  pin: suppliedPin,
  extractionDirectory,
  force = false,
  allowMissingEntry = false,
  linksInstalled = true,
}) {
  const pin = suppliedPin ?? loadPinnedPackagePin(here, pinFile);
  const tarballPath = resolve(here, pin.tarball);
  if (!existsSync(tarballPath)) {
    throw new Error(`[dogfood] pinned ${name} tarball missing at ${tarballPath}`);
  }

  const actualSha1 = sha1(readFileSync(tarballPath));
  if (actualSha1 !== pin.shasum) {
    throw new Error(
      `[dogfood] ${name} tarball integrity mismatch.\n` +
        `  expected sha1 ${pin.shasum}\n` +
        `  got      sha1 ${actualSha1}`,
    );
  }

  const root = join(here, extractionDirectory);
  const entryModulePath = join(root, pin.entryModule);
  if (force && existsSync(root)) rmSync(root, { recursive: true, force: true });
  const markerPath = join(root, ".js2-pinned-package.json");
  if (existsSync(entryModulePath) && !pinMarkerMatches(markerPath, pin, name)) {
    // The tarball pin can advance while an ignored extraction cache remains.
    // Do not compile stale bytes just because the old entry path still exists.
    rmSync(root, { recursive: true, force: true });
  }
  if (!existsSync(entryModulePath)) {
    mkdirSync(root, { recursive: true });
    execFileSync("tar", ["-xzf", tarballPath, "-C", root], { stdio: "pipe" });
    writeFileSync(
      markerPath,
      `${JSON.stringify({ name, version: pin.version, shasum: pin.shasum, entryModule: pin.entryModule }, null, 2)}\n`,
    );
  }
  if (!existsSync(entryModulePath) && !allowMissingEntry) {
    throw new Error(`[dogfood] extraction did not produce ${pin.entryModule} under ${root}`);
  }

  const dependencyNodeModulesPath = linksInstalled ? wireInstalledDependencies(root, name, pin) : null;
  return {
    root,
    entryModulePath,
    entryExists: existsSync(entryModulePath),
    dependencyNodeModulesPath,
    version: pin.version,
    pin,
  };
}

function listFiles(root, directory = root, files = []) {
  for (const name of readdirSync(directory).sort()) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) listFiles(root, path, files);
    else if (stat.isFile()) files.push(relative(root, path));
  }
  return files;
}

function verifyInstalledPayload(pinnedRoot, installedRoot, pin) {
  const installedPackage = manifestOf(installedRoot);
  if (installedPackage.version !== pin.version) {
    throw new Error(
      `[dogfood] installed ${pin.name} version mismatch: expected ${pin.version}, got ${installedPackage.version}`,
    );
  }

  const mismatches = [];
  for (const relativePath of listFiles(pinnedRoot)) {
    const pinnedPath = join(pinnedRoot, relativePath);
    const installedPath = join(installedRoot, relativePath);
    if (!existsSync(installedPath)) {
      mismatches.push(`${relativePath}: missing from installed package`);
      continue;
    }
    const pinned = readFileSync(pinnedPath);
    const installed = readFileSync(installedPath);
    if (!pinned.equals(installed)) mismatches.push(`${relativePath}: bytes differ`);
    if (mismatches.length >= 10) break;
  }
  if (mismatches.length > 0) {
    throw new Error(
      `[dogfood] installed ${pin.name} payload does not match the pinned npm tarball:\n${mismatches
        .map((value) => `  - ${value}`)
        .join("\n")}`,
    );
  }
}

/** Check every published file before using the installation's package keys for computed imports. */
export function installedPackage(setup, root) {
  const { pin } = setup;
  const pinnedRoot = join(setup.root, "package");
  verifyInstalledPayload(pinnedRoot, root, pin);
  const entryModulePath = join(root, relative(pinnedRoot, setup.entryModulePath));
  return { ...setup, root, driverRoot: setup.root, pinnedRoot, entryModulePath };
}

/** Use the exact importer that owns this dependency, including scoped packages with restricted exports. */
function dependencyOf(root, name) {
  const paths = createRequire(join(root, "package.json")).resolve.paths(name);
  for (const directory of paths ?? []) {
    const candidate = join(directory, name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
  }
  throw new Error(`[dogfood] missing dependency ${name} of ${root}`);
}

/** Install outside the repository so the benchmark and Node see the same declared dependencies.
 * Keep the lockfile's versions. Copy direct dependencies that would see optional peers via
 * the development tree, linking their required packages from the original importer. */
export function isolatedPackage(setup) {
  const { name } = setup.pin;
  if (!setup.dependencyNodeModulesPath) throw new Error(`[dogfood] ${name} must be installed`);
  const original = realpathSync(join(setup.dependencyNodeModulesPath, name));
  const driverRoot = mkdtempSync(join(tmpdir(), "js2-npm-"));
  process.once("exit", () => rmSync(driverRoot, { recursive: true, force: true }));
  const root = join(driverRoot, "node_modules", name);
  const copy = (from, to) => cpSync(from, to, { recursive: true, filter: (path) => basename(path) !== "node_modules" });
  copy(original, root);
  const link = (source, target) => {
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(source, target, "dir");
  };
  for (const dependency of Object.keys(manifestOf(root).dependencies)) {
    const source = dependencyOf(original, dependency);
    const target = join(root, "node_modules", dependency);
    const manifest = manifestOf(source);
    if (!Object.values(manifest.peerDependenciesMeta ?? {}).some((peer) => peer.optional)) {
      link(source, target);
      continue;
    }
    copy(source, target);
    for (const child of Object.keys(manifest.dependencies ?? {}))
      link(dependencyOf(source, child), join(target, "node_modules", child));
  }
  return { ...installedPackage(setup, root), driverRoot };
}
