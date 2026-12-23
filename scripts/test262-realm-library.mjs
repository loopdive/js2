// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8759) Where a realm library of the test262 runner lies on disk, what identifies it, and how it is written and read.
// The build script and the worker both ask here. If they disagreed about the path, each file would report a missing
// library, or worse, use one that another compiler built.

import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test262CompilerBundleHash } from "./test262-harness-cache.mjs";

/** Raise it when the content of the file changes its form. */
const FORMAT = 1;

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", ".test262-cache", "realm-library");

/** What the worker compiles every file with, as far as it can change a body of the library. */
export const REALM_LIBRARY_OPTIONS = Object.freeze({
  target: "standalone",
  hostBridge: "always",
  exceptionKindExport: true,
});

const sha256 = (...parts) => parts.reduce((hash, part) => hash.update(part), createHash("sha256")).digest("hex");

/**
 * The file of the library `name` compiled from `text` by this compiler. Another compiler, text or option is another
 * path, so an old library is a miss and never a wrong one.
 *
 * @param {string} name
 * @param {string} text
 * @param {{ root?: string, env?: Record<string, string | undefined>, scriptsDir?: string }} [place]
 */
export function realmLibraryPath(name, text, { root = DEFAULT_ROOT, env, scriptsDir } = {}) {
  const key = sha256(JSON.stringify([FORMAT, REALM_LIBRARY_OPTIONS]), "\0", text).slice(0, 16);
  return join(root, `bundle-${test262CompilerBundleHash({ env, scriptsDir })}`, `${name}-${key}.library`);
}

/** The content of the file, checked against the digest in front of it. */
export function readRealmLibrary(path) {
  if (!existsSync(path)) throw new Error(`realm library missing: ${path}`);
  const file = readFileSync(path);
  const content = file.subarray(64);
  if (file.toString("latin1", 0, 64) !== sha256(content)) throw new Error(`realm library altered: ${path}`);
  return content;
}

/** Readers see the whole file or none. */
function writeRealmLibrary(path, content) {
  const temporary = `${path}.${process.pid}`;
  writeFileSync(temporary, Buffer.concat([Buffer.from(sha256(content), "latin1"), content]));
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
 * Build the library at `path` unless it is there. A second builder waits for the first: the build takes about 30 s and
 * more than 1 GB. The lock saves that work, it does not protect the file, which appears whole in any case.
 *
 * @param {string} path
 * @param {() => Uint8Array | Promise<Uint8Array>} build
 * @returns {Promise<boolean>} whether this call built it
 */
export async function buildRealmLibraryOnce(path, build) {
  mkdirSync(dirname(path), { recursive: true });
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
