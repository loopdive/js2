// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What builds of the command line keep for later ones: a directory per compiler and kind, with one file per question.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Another compiler may give another answer, so each has a directory of its own, named by the content of its files: all
 * beside the command line, or that one file where it holds the whole compiler (`scripts/build-standalone-cli.mjs`).
 */
function fingerprintOf(commandLine: string): string {
  const beside = dirname(commandLine);
  const isWhole = !existsSync(join(beside, `index${extname(commandLine)}`));
  const files = isWhole
    ? [commandLine]
    : readdirSync(beside, { recursive: true, encoding: "utf8" })
        .filter((name) => extname(name) === extname(commandLine))
        .map((name) => join(beside, name))
        .filter((file) => statSync(file, { throwIfNoEntry: false })?.isFile())
        .sort();
  const hash = createHash("sha256");
  for (const file of files) hash.update(readFileSync(file)).update("\0");
  return hash.digest("hex").slice(0, 16);
}

/**
 * Where a build without `--cache-dir` keeps what it must (#6794): the nearest `node_modules` at or above `start`, else the
 * user's own directory for caches; never `start` itself, which is the user's source tree.
 */
export function defaultCacheDirectory(start: string): string {
  for (let directory = start; ; directory = dirname(directory)) {
    const modules = join(directory, "node_modules");
    if (existsSync(modules)) return join(modules, ".cache", "js2wasm");
    if (dirname(directory) === directory) break;
  }
  const { LOCALAPPDATA, XDG_CACHE_HOME } = process.env;
  const own = {
    win32: LOCALAPPDATA ?? tmpdir(),
    darwin: join(homedir(), "Library", "Caches"),
  }[process.platform as string];
  return join(own ?? XDG_CACHE_HOME ?? join(homedir(), ".cache"), "js2wasm");
}

/** Answers by question. A directory that cannot be read or written makes the build slower, not wrong and not a failure. */
export function openCacheDirectory(cacheDir: string, kind: string, commandLine = fileURLToPath(import.meta.url)) {
  const compiler = fingerprintOf(commandLine);
  const open = (name: string) => openContentStore(join(cacheDir, name, compiler), name === "functions");
  return { ...open(kind), sibling: open };
}

/** A store whose keys already identify all inputs, including the compiler. */
export function openContentStore(directory: string, sharesAnswers = false) {
  // Many functions have the same relocatable body. Keep small stage answers for this build only (at most 1 MiB).
  const recent = sharesAnswers ? new Map<string, Buffer>() : undefined;
  const remember = (file: string, answer: string | Uint8Array) => {
    if (!recent) return;
    if (recent.size === 256) recent.clear();
    if (typeof answer === "string" || answer.byteLength > 4096) recent.delete(file);
    else recent.set(file, Buffer.from(answer));
  };
  const fileOf = (question: string | Uint8Array) =>
    join(directory, createHash("sha256").update(question).digest("hex"));
  return {
    fileOf,
    read(question: string | Uint8Array): Buffer | undefined {
      try {
        const file = fileOf(question);
        const cached = recent?.get(file);
        if (cached) return Buffer.from(cached);
        const bytes = readFileSync(file);
        remember(file, bytes);
        return bytes;
      } catch {
        return undefined;
      }
    },
    /** Readers see the whole answer or none. */
    write(question: string | Uint8Array, answer: string | Uint8Array): void {
      const file = fileOf(question);
      const unfinished = `${file}.${randomUUID()}`;
      try {
        mkdirSync(directory, { recursive: true });
        writeFileSync(unfinished, answer);
        renameSync(unfinished, file);
        remember(file, answer);
      } catch {
        // The next build makes the answer again.
      }
    },
  };
}
