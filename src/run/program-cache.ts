// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9649) What `js2 --cache` keeps between its calls. A checksum stands before each answer: V8 does not notice damaged
 * machine code and crashes in it.
 */
import { createHash } from "node:crypto";
import { readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { openContentStore } from "../cli-cache-directory.js";
import { privateFolder } from "./private-folder.js";

const DAY = 24 * 60 * 60 * 1000;
const KEPT_UNREAD = 30 * DAY;

export const cacheFolder = (): string => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "js2");

export interface ProgramCache {
  /** Undefined also for a damaged answer. */
  read(question: string): Buffer | undefined;
  write(question: string, answer: Uint8Array): void;
}

const CHECKSUM_LENGTH = 32;
const checksum = (bytes: Uint8Array): Buffer => createHash("sha256").update(bytes).digest();

/** Removes the files of `folder` that nobody read or wrote for `ms`. */
function forgetUnread(folder: string, ms: number): void {
  for (const name of readdirSync(folder)) {
    const file = join(folder, name);
    const found = statSync(file, { throwIfNoEntry: false });
    if (found && Date.now() - found.mtimeMs > ms) rmSync(file, { force: true });
  }
}

/** For `forgetUnread`. */
function noteReading(file: string): void {
  try {
    utimesSync(file, new Date(), new Date());
  } catch {
    // Another call may have removed it. What was read counts all the same.
  }
}

export function openProgramCache(folder: string): ProgramCache {
  const { fileOf, read, write } = openContentStore(privateFolder(folder));
  return {
    read(question) {
      const stored = read(question);
      const answer = stored?.subarray(CHECKSUM_LENGTH);
      if (!answer || !checksum(answer).equals(stored!.subarray(0, CHECKSUM_LENGTH))) return undefined;
      noteReading(fileOf(question));
      return answer;
    },
    write(question, answer) {
      write(question, Buffer.concat([checksum(answer), answer]));
      forgetUnread(folder, KEPT_UNREAD);
    },
  };
}
