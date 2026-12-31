// ESLint needs its installed dependency context. Keep the driver outside node_modules.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installedPackage, loadPinnedPackagePin, setupPinnedPackage } from "./setup-pinned-package.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY_ROOT = resolve(HERE, "../..");
const requireFromHere = createRequire(import.meta.url);

export function loadPin() {
  return loadPinnedPackagePin(HERE, "eslint-pin.json");
}

function resolveInstalledRoot() {
  const logicalRoot = resolve(REPOSITORY_ROOT, "node_modules/eslint");
  if (existsSync(join(logicalRoot, "package.json"))) return logicalRoot;
  try {
    return dirname(requireFromHere.resolve("eslint/package.json"));
  } catch {
    throw new Error("[dogfood] eslint devDependency is unavailable; run pnpm install before the ESLint harness");
  }
}

export function setupEslint(options = {}) {
  const setup = setupPinnedPackage({
    here: HERE,
    name: "eslint",
    pin: loadPin(),
    extractionDirectory: ".eslint",
    linksInstalled: false,
    force: options.force,
  });
  return installedPackage(setup, resolveInstalledRoot());
}
