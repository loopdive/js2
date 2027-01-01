// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10090) Python at a prompt: `pnpm run python` without a file. The session runs in a thread of its own, so that
 * Ctrl-C can stop a command, and with the stack that Python's 1000 nested calls need.
 */
import { createInterface } from "node:readline";
import { Worker } from "node:worker_threads";
import { needsMore } from "../packages/frontend-python/src/interactive/input.js";
import type { Answer } from "../packages/frontend-python/src/interactive/session.js";
import type { Setup } from "./python-prompt-session.mjs";

const STACK_MB = 64;
const [READY, MORE] = [">>> ", "... "];

/** The places that both threads share: 0 is not 0 while Ctrl-C waits, 1 is the number of parts of the output not shown yet. */
export type State = 0 | 1;

/** Resolves with the exit code when the session is over. */
export async function runPrompt(): Promise<number> {
  const shared = new Int32Array(new SharedArrayBuffer(8));
  const session = new Worker(new URL("./python-prompt-session.mts", import.meta.url), {
    workerData: { shared } satisfies Setup,
    resourceLimits: { stackSizeMb: STACK_MB },
  });
  const isTerminal = Boolean(process.stdin.isTTY);
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: isTerminal, prompt: "" });
  const lines: string[] = [];
  const waiting: string[] = [];
  let [isRunning, hasEnded, exitCode] = [false, false, 0];
  /** What is in the line that the cursor is in, which the prompt goes behind. */
  let shown = "";

  const prompt = (text: string): void => {
    if (!isTerminal) return;
    terminal.setPrompt(shown + text);
    terminal.prompt();
    shown = "";
  };
  /** Take lines until a command is whole; those behind it wait for its end. */
  const advance = (): void => {
    while (!isRunning && waiting.length) {
      lines.push(waiting.shift()!);
      const command = lines.join("\n");
      if (needsMore(command)) {
        prompt(MORE);
        continue;
      }
      run(command);
    }
    if (isRunning || !hasEnded) return;
    if (lines.length) run(lines.join("\n"));
    else void session.terminate();
  };
  const run = (command: string): void => {
    lines.length = 0;
    if (!command.trim()) return prompt(READY);
    isRunning = true;
    session.postMessage(command);
  };

  terminal.on("line", (line) => {
    waiting.push(line);
    advance();
  });
  terminal.on("close", () => {
    hasEnded = true;
    advance();
  });
  terminal.on("SIGINT", () => {
    if (isRunning) return void Atomics.store(shared, 0, 1);
    lines.length = 0;
    process.stdout.write("\nKeyboardInterrupt\n");
    // Take back what is typed: to the end of the line, then delete to its start.
    terminal.write(null, { ctrl: true, name: "e" });
    terminal.write(null, { ctrl: true, name: "u" });
    prompt(READY);
  });
  session.on("message", ({ text, outcome }: Answer) => {
    if (text !== undefined) {
      process.stdout.write(text);
      shown = (shown + text).slice(-1000).split("\n").at(-1)!;
      Atomics.sub(shared, 1, 1);
      Atomics.notify(shared, 1);
    }
    if (!outcome) return;
    if (outcome.error !== undefined) console.error(outcome.error);
    if (outcome.exitCode !== undefined) {
      exitCode = outcome.exitCode;
      return void session.terminate();
    }
    isRunning = false;
    if (!waiting.length) prompt(READY);
    advance();
  });

  if (isTerminal) console.log("Python in js2. Ctrl-C stops a command, exit() or Ctrl-D ends the session.");
  prompt(READY);
  await new Promise<void>((resolve, reject) => {
    session.once("error", reject);
    session.once("exit", () => resolve());
  });
  terminal.close();
  return exitCode;
}
