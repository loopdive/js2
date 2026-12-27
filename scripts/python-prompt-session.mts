// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10090) The thread of `python-prompt.mts` that runs the commands. */
import { parentPort, workerData } from "node:worker_threads";
import { type Outcome, PythonSession } from "../src/frontend/python/interactive/session.js";
import { besides } from "./python-files.mjs";

export interface Setup {
  /** Not 0 while somebody wants the command to stop. */
  readonly interrupt: Int32Array;
}

/** A part of what a command prints, or its end. */
export interface Answer {
  readonly text?: string;
  readonly outcome?: Outcome;
}

const { interrupt } = workerData as Setup;
const answer = (message: Answer): void => parentPort!.postMessage(message);

const session = new PythonSession({
  print: (text) => answer({ text }),
  find: besides("."),
  isInterrupted: () => Atomics.exchange(interrupt, 0, 0) !== 0,
});

parentPort!.on("message", (command: string) => {
  // One that came too late for the command before.
  Atomics.store(interrupt, 0, 0);
  answer({ outcome: session.enter(command) });
});
