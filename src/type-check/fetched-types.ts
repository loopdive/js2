// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The declarations that others wrote for a package which has none (`@types`), fetched from npm into a cache. npm
// checks and unpacks them and runs no script of a package. The registry learns which package they are for, so a scoped
// one, as companies use for their own, is asked for only where it came from the public registry itself.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type PackageVersion, typesPackage } from "./declarations.js";

const REGISTRY = "https://registry.npmjs.org/";
const TIMEOUT_MS = 60_000;

/** Installs `specifier` in `folder`: false where the registry has no such package. Throws for any other failure. */
export type Install = (specifier: string, folder: string) => Promise<boolean>;

export class FetchedTypes {
  /** What failed is not tried again before the next start. */
  readonly #tried = new Set<string>();

  constructor(
    private readonly cache = join(cacheFolder(), "js2wasm", "types"),
    private readonly install: Install = installWithNpm,
  ) {}

  /** Where the declarations for the package are, or a folder without any where nobody wrote some. */
  readonly folderOf = ({ name, version }: PackageVersion): string | undefined => {
    const release = releaseOf(version);
    const folder = release && join(this.cache, `${typesPackage(name)}@${release.major}.${release.minor}`);
    return folder && existsSync(folder) ? folder : undefined;
  };

  /** Whether there is something new for one of the packages. */
  async fetch(packages: readonly PackageVersion[]): Promise<boolean> {
    const found = await Promise.all(packages.filter(isPublic).map((each) => this.#fetch(each)));
    return found.includes(true);
  }

  async #fetch({ name, version }: PackageVersion): Promise<boolean> {
    const release = releaseOf(version);
    if (!release) return false;
    const { major, minor } = release;
    const types = typesPackage(name);
    const folder = join(this.cache, `${types}@${major}.${minor}`);
    if (existsSync(folder) || this.#tried.has(folder)) return false;
    this.#tried.add(folder);
    mkdirSync(dirname(folder), { recursive: true });
    // Another process sees all of it or nothing.
    const unfinished = mkdtempSync(join(this.cache, "unfinished-"));
    writeFileSync(join(unfinished, "package.json"), "{}");
    try {
      // They have the major and minor version of what they describe, though not for each release.
      const isFound =
        (await this.install(`${types}@${major}.${minor}`, unfinished)) ||
        (await this.install(`${types}@${major}`, unfinished));
      renameSync(unfinished, folder);
      return isFound;
    } finally {
      rmSync(unfinished, { recursive: true, force: true });
    }
  }
}

const releaseOf = (version: string): { readonly major: string; readonly minor: string } | undefined => {
  const [, major, minor] = /^(\d+)\.(\d+)\./.exec(version) ?? [];
  return major && minor ? { major, minor } : undefined;
};

function isPublic({ name, folder }: PackageVersion): boolean {
  if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) return false;
  if (!name.startsWith("@")) return true;
  try {
    const installed = JSON.parse(readFileSync(join(folder, "..", "..", ".package-lock.json"), "utf8"));
    return installed.packages[`node_modules/${name}`].resolved.startsWith(REGISTRY);
  } catch {
    return false;
  }
}

function cacheFolder(): string {
  const { XDG_CACHE_HOME, LOCALAPPDATA } = process.env;
  if (XDG_CACHE_HOME) return XDG_CACHE_HOME;
  if (process.platform === "win32" && LOCALAPPDATA) return LOCALAPPDATA;
  return join(homedir(), ...(process.platform === "darwin" ? ["Library", "Caches"] : [".cache"]));
}

const installWithNpm: Install = (specifier, folder) =>
  new Promise((resolve, reject) => {
    const options = "--ignore-scripts --no-audit --no-fund --no-package-lock --no-update-notifier".split(" ");
    execFile(
      "npm",
      ["install", ...options, specifier],
      // On Windows, npm is a script that only a shell runs.
      { cwd: folder, timeout: TIMEOUT_MS, shell: process.platform === "win32" },
      (error, _, messages) => {
        if (!error) return resolve(true);
        if (/\b(E404|ETARGET)\b/.test(messages)) return resolve(false);
        reject(new Error(`cannot fetch ${specifier}: ${messages.trim().split("\n")[0] || error.message}`));
      },
    );
  });
