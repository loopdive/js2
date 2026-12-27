// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10213) A program with linked packages is there after seconds and runs slowly, one that is compiled whole the other
 * way round. So the command writes the first, and then puts the second in its place.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

export const OPTIMIZE_AFTER = "--optimize-after";

export interface LinkedOutput {
  readonly directory: string;
  readonly wasmPath: string;
  readonly binary: Uint8Array;
}

/** This command again, in a process of its own: the linked build still holds its memory. */
function buildWhole(args: readonly string[], directory: string): Promise<{ status: number | null; messages: string }> {
  const ownArgs = args.filter((arg) => arg !== OPTIMIZE_AFTER);
  const command = [...process.execArgv, process.argv[1]!, ...ownArgs];
  // The last of two equal options counts.
  const child = spawn(process.execPath, [...command, "--package-link", "whole-program", "--out", directory], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  let messages = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => (messages += text));
  return new Promise((done, fail) => {
    child.on("error", fail);
    child.on("close", (status) => done({ status, messages }));
  });
}

/** Whether no later command has written another program in the meantime. */
const isStillThere = ({ wasmPath, binary }: LinkedOutput): boolean => {
  try {
    return readFileSync(wasmPath).equals(binary);
  } catch {
    return false;
  }
};

/** Compiles the program of `args` whole and replaces the files of its `linked` build. Answers what to tell the user. */
export async function replaceByWholeBuild(args: readonly string[], linked: LinkedOutput): Promise<string> {
  // Beside the files it replaces, because a rename cannot cross file systems.
  const fresh = mkdtempSync(join(linked.directory, ".js2-whole-"));
  try {
    const { status, messages } = await buildWhole(args, fresh);
    if (status !== 0) throw new Error(`the program could not be compiled whole; the linked one stays\n${messages}`);
    if (!isStillThere(linked)) return `${linked.wasmPath} has changed in the meantime and stays as it is.`;
    for (const file of readdirSync(fresh)) renameSync(join(fresh, file), join(linked.directory, file));
    return `${linked.wasmPath}  (${readFileSync(linked.wasmPath).length} bytes, compiled as a whole)`;
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}
