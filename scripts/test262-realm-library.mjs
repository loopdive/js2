// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8759) Where a compiled realm library of the test262 runner lies on disk, what identifies it, and how it is written.
// The build script and the worker both ask here. If they disagreed about the path, each file would report a missing
// library, or worse, use one that another compiler built.

import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(SCRIPTS_DIR, "..", ".test262-cache", "realm-library");

/** The compiler bundle's identity: `TEST262_BUNDLE_HASH` if the caller names one, else the hash of the file. */
function compilerBundleHash(env, scriptsDir) {
  if (env.TEST262_BUNDLE_HASH) return env.TEST262_BUNDLE_HASH;
  const bundle = join(scriptsDir, "compiler-bundle.mjs");
  if (!existsSync(bundle))
    throw new Error(`a realm library belongs to a compiler bundle, and there is none: ${bundle}`);
  return createHash("sha256").update(readFileSync(bundle)).digest("hex").slice(0, 16);
}

/**
 * The file of the library `name` compiled from `text` by this compiler. Another compiler or text is another path, so an
 * old library is a miss and never a wrong one.
 *
 * @param {string} name
 * @param {string} text
 * @param {{ root?: string, env?: Record<string, string | undefined>, scriptsDir?: string }} [place]
 */
export function realmLibraryPath(
  name,
  text,
  { root = DEFAULT_ROOT, env = process.env, scriptsDir = SCRIPTS_DIR } = {},
) {
  const key = createHash("sha256").update(text).digest("hex").slice(0, 16);
  return join(root, `bundle-${compilerBundleHash(env, scriptsDir)}`, `${name}-${key}.wasm`);
}

/** Whether the run takes the compiled libraries (`TEST262_REALM_LIBRARY`). */
export function takesCompiledLibraries(raw) {
  if (raw === undefined || raw === "" || raw === "source") return false;
  if (raw === "compiled") return true;
  throw new Error(`Invalid realm library form: ${raw}; expected source or compiled`);
}

/**
 * `supplies` with each library as the pre-warm step compiled it. A worker reads the file for the first test that names
 * the library. A missing or damaged file fails that test and every later one by name: the text in its place would take
 * the time the runner allows for a whole test. (#9509) A program that needs another library too, such as Intl's, cannot
 * be put on a compiled one: it takes both as text.
 *
 * @param {{ library: object, text: string }[]} supplies
 * @param {(stored: Uint8Array) => object} decode the compiler's `decodeLibrary`
 */
export const compiledSupplies = (supplies, decode, place) =>
  supplies.map(({ library, text }) => {
    // The path names the compiler this process has loaded, whatever is built while it runs.
    const path = realmLibraryPath(library.name, text, place);
    let loaded;
    const load = () => (loaded ??= decode(readFileSync(path)));
    return { library, kind: "compiled", load, text };
  });

function removeDamaged(path, check) {
  if (!existsSync(path)) return;
  try {
    check(readFileSync(path));
  } catch (error) {
    console.error(`${path} is built again: ${error.message}`);
    rmSync(path, { force: true });
  }
}

/** Readers see the whole file or none. */
function writeRealmLibrary(path, content) {
  const temporary = `${path}.${process.pid}`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** The process that holds the lock, or this one if the lock went away in between: then there is nothing to remove. */
function lockOwner(lock) {
  try {
    return Number(readFileSync(lock, "latin1"));
  } catch (error) {
    if (error.code === "ENOENT") return process.pid;
    throw error;
  }
}

/**
 * Take the lock, or say that another builder has it. The lock of a builder that died is removed. Of two waiters that see
 * the same dead builder, the second may remove a live lock: then two build, and the file still appears whole.
 */
function takeLock(lock) {
  // A link brings the name and the content at once: nobody reads a lock without its owner.
  const mine = `${lock}.${process.pid}`;
  writeFileSync(mine, String(process.pid));
  try {
    linkSync(mine, lock);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (!isRunning(lockOwner(lock))) rmSync(lock, { force: true });
    return false;
  } finally {
    rmSync(mine, { force: true });
  }
}

/**
 * Build the library at `path` unless a good one is there: one `check` refuses is built again. A second builder waits for
 * the first: the build takes about a minute and more than 1 GB. The lock saves that work, it does not protect the file,
 * which appears whole in any case.
 *
 * @param {string} path
 * @param {() => Uint8Array | Promise<Uint8Array>} build
 * @param {(content: Uint8Array) => unknown} check throws for a damaged file
 * @returns {Promise<boolean>} whether this call built it
 */
export async function buildRealmLibraryOnce(path, build, check) {
  mkdirSync(dirname(path), { recursive: true });
  removeDamaged(path, check);
  const lock = `${path}.lock`;
  let waiting = false;
  while (!existsSync(path)) {
    if (!takeLock(lock)) {
      // A number of a dead builder can belong to another program by now, and then nobody ever builds.
      if (!waiting) console.error(`waiting for the builder in ${lock}; delete it if that process is no builder`);
      waiting = true;
      await delay(200);
      continue;
    }
    try {
      if (existsSync(path)) return false;
      writeRealmLibrary(path, await build());
      return true;
    } finally {
      rmSync(lock, { force: true });
    }
  }
  return false;
}
