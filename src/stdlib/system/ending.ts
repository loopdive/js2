// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) `process.exit` and `process.exitCode`. */

function __js2b_exit(status: number): number {
  return status;
}
function __js2b_status(status: number): number {
  return status;
}

type Status = number | string | null | undefined;
let held: Status;

/** The status as the system has it. */
function numberOf(status: Status): number {
  const number = Number(status ?? 0);
  if (!Number.isInteger(number)) throw new TypeError(`The "code" argument must be an integer. Received ${status}`);
  return ((number % 256) + 256) % 256;
}

export const exitCode = (): Status => held;

export function setExitCode(status: Status): void {
  __js2b_status(numberOf(status));
  held = status;
}

export function exit(status: Status = held): never {
  __js2b_exit(numberOf(status));
  throw new Error("process.exit() came back");
}
