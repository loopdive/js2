// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10244) Matrix planning reads metadata only. Install in a disposable, lock-specific
// directory on first measurement, never in the repository's own node_modules.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const projectRoot = resolve(here, "../../..");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const packages = json(join(here, "package.json")).dependencies;
const entries = json(join(here, "entries.json"));
const lock = readFileSync(join(here, "package-lock.json"), "utf8");
const lockedPackages = JSON.parse(lock).packages;
const lockHash = createHash("sha256").update(lock).digest("hex");
export const popularNames = Object.freeze(Object.keys(packages));
export const hasPopularEntry = (name) => Object.hasOwn(packages, name);
export const declarationsOnly = (name) => hasPopularEntry(name) && entries[name]?.endsWith(".d.ts") === true;
export const downloads = json(join(here, "downloads.json"));

export function cacheRoot(repoRoot = projectRoot) {
  return join(repoRoot, ".tmp/npm-popular", lockHash);
}

// Warm Node runs at the project root and the bundled drivers run at the guest root.
export const whichPath = ".tmp/npm-popular/which-bin-v1";

function cachedDirectory(root, populate) {
  if (existsSync(root)) return root;
  const parent = dirname(root);
  mkdirSync(parent, { recursive: true });
  const temp = mkdtempSync(join(parent, "install-"));
  try {
    populate(temp);
    // Another focused worker can finish the same immutable directory first.
    try {
      renameSync(temp, root);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code) || !existsSync(root)) throw error;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return root;
}

function installedRoot() {
  return cachedDirectory(cacheRoot(), (temp) => {
    for (const file of ["package.json", "package-lock.json"]) copyFileSync(join(here, file), join(temp, file));
    execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: temp, timeout: 180000 });
  });
}

export function setupPopular(name) {
  if (!hasPopularEntry(name)) throw new Error("Unpinned package " + name);
  const root = installedRoot();
  const dir = join(root, "node_modules", name);
  const manifest = readFileSync(join(dir, "package.json"), "utf8");
  const meta = JSON.parse(manifest);
  const entryModule = entries[name];
  const entryModulePath = join(dir, entryModule);
  if (meta.name !== name || meta.version !== packages[name] || !existsSync(entryModulePath))
    throw new Error("Mismatched npm installation for " + name);
  // The ESM export of a dual package often has its own package.json in dist/esm.
  let scope = dirname(entryModulePath);
  while (scope !== dir && !existsSync(join(scope, "package.json"))) scope = dirname(scope);
  const type = scope === dir ? meta.type : json(join(scope, "package.json")).type;
  const shape = declarationsOnly(name)
    ? "declarations"
    : entryModule.endsWith(".mjs") || (type === "module" && !entryModule.endsWith(".cjs"))
      ? "esm-project"
      : "cjs-project";
  const privateFs = guestFiles(name, root, manifest);
  return {
    ...(privateFs && { privateFs }),
    root: dir,
    driverRoot: root,
    version: meta.version,
    entryModulePath,
    pin: {
      name,
      version: meta.version,
      entryModule,
      shape,
      tarball: lockedPackages["node_modules/" + name].resolved,
    },
  };
}

// isexe.sync follows symlinks with stat. Copy only permissions, never executable contents.
function fileModes(names, host, guest) {
  const files = {};
  for (const name of names) {
    const stat = statSync(join(host, name), { throwIfNoEntry: false });
    if (stat?.isFile()) files[guest + "/" + name] = { text: "", mode: stat.mode & 0o777 };
  }
  return files;
}

function guestFiles(name, root, manifest) {
  if (name === "find-up") {
    // Materialize the install directory through its real package manifest.
    return {
      "/package.json": readFileSync(join(root, "package.json"), "utf8"),
      [`/node_modules/${name}/package.json`]: manifest,
    };
  }
  if (name === "isexe") return fileModes(["sh", "ls"], "/bin", "/bin");
  if (name === "which") {
    const modes = { node: 0o755, npm: 0o755, "js2-noexec": 0o644 };
    const host = cachedDirectory(join(projectRoot, whichPath), (dir) => {
      for (const [command, mode] of Object.entries(modes)) writeFileSync(join(dir, command), "", { mode });
    });
    return fileModes(Object.keys(modes), host, "/" + whichPath);
  }
}
