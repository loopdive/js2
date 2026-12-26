// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What builds of the command line keep for later ones: a directory per compiler and kind, with one file per question.

import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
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

/** For `forget`. A directory that is only readable forgets nothing. */
function noteReading(file: string): void {
  try {
    utimesSync(file, new Date(), new Date());
  } catch {
    // Its answers count all the same.
  }
}

/** The answers of one compiler to questions of one kind. */
export const openCacheDirectory = (cacheDir: string, kind: string, commandLine = fileURLToPath(import.meta.url)) =>
  answersIn(join(cacheDir, kind, fingerprintOf(commandLine)));

/** Answers by question. A directory that cannot be read or written makes the build slower, not wrong and not a failure. */
export function answersIn(directory: string) {
  const fileOf = (question: string | Uint8Array) =>
    join(directory, createHash("sha256").update(question).digest("hex"));
  return {
    read(question: string | Uint8Array): Buffer | undefined {
      try {
        const file = fileOf(question);
        const answer = readFileSync(file);
        noteReading(file);
        return answer;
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
      } catch {
        // The next build makes the answer again.
      }
    },
    /** Removes what nobody read or wrote for `ms`. */
    forget(ms: number): void {
      for (const name of readdirSync(directory)) {
        const file = join(directory, name);
        const found = statSync(file, { throwIfNoEntry: false });
        if (found && Date.now() - found.mtimeMs > ms) rmSync(file, { force: true });
      }
    },
  };
}
