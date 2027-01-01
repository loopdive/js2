// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10146) Runs the commands of the Python tab, away from the page, which stays usable while one takes long. */
import { moduleIn } from "../../src/compiler/python-modules.js";
import { compilingSession, warmUp } from "../../src/compiler/python-session.js";
import type { Answer } from "../../packages/frontend-python/src/interactive/session.js";
import { MOST_CHARACTERS } from "./python-transcript.js";

/** The program in the editor, whose Python files a command can import. */
export interface OpenFiles {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
}

export interface Command extends OpenFiles {
  readonly text: string;
  /** The URL of an object that is there until somebody wants the command to stop. */
  readonly permit: string;
}

/** The page would not get to anything else if each `print` were a message. */
const SEND_MS = 100;
const ASK_MS = 100;

const send = (answer: Answer): void => self.postMessage(answer);

/** A browser gives this thread room for 80 to 300 nested calls, by what is between them. The compiler needs some of it too. */
const SAFE_DEPTH = 60;

let current: Command;
let wantsStop = false;
let unsent = "";
let [lastSent, lastAsked] = [0, 0];

function flush(now: number): void {
  if (unsent) send({ text: unsent });
  unsent = "";
  lastSent = now;
}

/** No message arrives while a command runs, and memory that threads share needs headers that GitHub Pages does not send. */
function isAllowed(): boolean {
  const request = new XMLHttpRequest();
  request.open("GET", current.permit, false);
  try {
    request.send();
    return true;
  } catch {
    return false;
  }
}

const session = compilingSession({
  safeDepth: SAFE_DEPTH,
  print: (text) => {
    unsent = `${unsent}${text}`.slice(-MOST_CHARACTERS);
    const now = performance.now();
    if (now - lastSent > SEND_MS) flush(now);
  },
  find: (name) => moduleIn(current)(name),
  isInterrupted: () => {
    const now = performance.now();
    if (wantsStop || now - lastAsked < ASK_MS) return false;
    lastAsked = now;
    flush(now);
    return (wantsStop = !isAllowed());
  },
});

/** Behind a command that has been typed while this was loading. */
const warming = setTimeout(warmUp);

self.addEventListener("message", ({ data }: MessageEvent<Command>) => {
  clearTimeout(warming);
  current = data;
  wantsStop = false;
  lastAsked = performance.now();
  const outcome = session.enter(data.text);
  flush(performance.now());
  send({ outcome });
});

// The page can say that Python is there.
send({});
