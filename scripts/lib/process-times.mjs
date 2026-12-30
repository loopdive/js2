// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The times of a program that ends with scripts/python-import/itself.py or does the same, in the form of `measureStart` (website/public/shared/measure.js). */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";

/** What itself.py prints. The cold time ends with its first line. */
export const timesOf = (output, cold) => ({ cold, warm: Number(output.split("\n")[1]) });

/** The cold time includes the start of the process, for a Python file that of the interpreter. */
export async function measureProcess(command, ...args) {
  const started = performance.now();
  const { stdout } = spawn(command, args, { stdio: ["ignore", "pipe", "inherit"] });
  await once(stdout, "readable");
  const cold = performance.now() - started;
  return timesOf(await text(stdout), cold);
}
