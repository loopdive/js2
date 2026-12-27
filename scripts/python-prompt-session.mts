// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10090) The thread of `python-prompt.mts` that runs the commands. */
import { parentPort, workerData } from "node:worker_threads";
import type { State } from "./python-prompt.mjs";
import { type Outcome, PythonSession } from "../src/frontend/python/interactive/session.js";
import { compileSessionCode } from "../src/compiler/python-session.js";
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

const compile = compileSessionCode;
const find = besides(".");
const session = new PythonSession({
  compile,
  print: (text) => {
    const unshown = Atomics.add(shared, UNSHOWN, 1) + 1;
    answer({ text });
    if (unshown > MOST_UNSHOWN) Atomics.wait(shared, UNSHOWN, unshown, 1000);
  },
  find,
  isInterrupted: () => Atomics.exchange(shared, INTERRUPT, 0) !== 0,
});

/**
 * The compiler takes ten times as long for its first programs as later. So it compiles this one while the first command
 * is typed.
 */
const WARM_UP = `
words = {}
for _ in range(3):
    for word in ["a", "b"]:
        words[word] = words.get(word, 0) + len(word)
`;
const IDLE_MS = 200;
const warmUp = setTimeout(
  () => new PythonSession({ compile, find, print: () => {}, isEager: true }).enter(WARM_UP),
  IDLE_MS,
);

parentPort!.on("message", (command: string) => {
  clearTimeout(warmUp);
  // One that came too late for the command before.
  Atomics.store(shared, INTERRUPT, 0);
  answer({ outcome: session.enter(command) });
});
