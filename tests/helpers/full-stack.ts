// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Calls a program where the stack is full, and again in each function around that one until it comes to its end. Each
 * call has a little more room, so together they stop at many places. Answers how many were stopped.
 */
export function callOnFullStack(call: () => unknown): number {
  let stopped = 0;
  const callDeeper = (): boolean => {
    let isDone = false;
    try {
      isDone = callDeeper();
    } catch {
      // The stack is full.
    }
    if (isDone) return true;
    try {
      call();
      return true;
    } catch {
      stopped++;
      return false;
    }
  };
  if (!callDeeper()) throw new Error("the program does not come to its end where there is room");
  return stopped;
}
