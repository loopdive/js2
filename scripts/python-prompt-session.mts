// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10090) The thread of `python-prompt.mts` that runs the commands. */
import { parentPort, workerData } from "node:worker_threads";
import type { State } from "./python-prompt.mjs";
import { compilingSession, warmUp } from "../src/compiler/python-session.js";
import type { Outcome } from "../src/frontend/python/interactive/session.js";
import { besides } from "./python-files.mjs";

export interface Setup {
  readonly shared: Int32Array;
}

/** A part of what a command prints, or its end. */
export interface Answer {
  readonly text?: string;
  readonly outcome?: Outcome;
}

const { shared } = workerData as Setup;
const answer = (message: Answer): void => parentPort!.postMessage(message);

const [INTERRUPT, UNSHOWN]: readonly [State, State] = [0, 1];
/** How many parts of the output can wait: more would still come long after Ctrl-C. */
const MOST_UNSHOWN = 100;

const session = compilingSession({
  print: (text) => {
    const unshown = Atomics.add(shared, UNSHOWN, 1) + 1;
    answer({ text });
    if (unshown > MOST_UNSHOWN) Atomics.wait(shared, UNSHOWN, unshown, 1000);
  },
  find: besides("."),
  isInterrupted: () => Atomics.exchange(shared, INTERRUPT, 0) !== 0,
});

const IDLE_MS = 200;
/** While the first command is typed. */
const warming = setTimeout(warmUp, IDLE_MS);

parentPort!.on("message", (command: string) => {
  clearTimeout(warming);
  // One that came too late for the command before.
  Atomics.store(shared, INTERRUPT, 0);
  answer({ outcome: session.enter(command) });
});
