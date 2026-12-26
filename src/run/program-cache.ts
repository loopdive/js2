// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9649) What `js2 --cache` keeps between its calls. */
import { homedir } from "node:os";
import { join } from "node:path";
import { answersIn } from "../cli-cache-directory.js";
import { privateFolder } from "./private-folder.js";

const DAY = 24 * 60 * 60 * 1000;
const KEPT_UNREAD = 30 * DAY;

export const cacheFolder = (): string => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "js2");

export type ProgramCache = Pick<ReturnType<typeof answersIn>, "read" | "write">;

export function openProgramCache(folder: string): ProgramCache {
  const { read, write, forget } = answersIn(privateFolder(folder));
  return {
    read,
    write(question, answer) {
      write(question, answer);
      forget(KEPT_UNREAD);
    },
  };
}
