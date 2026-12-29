// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Both Node's internal/validators and the small process validate before reaching this WASI boundary. */
function __js2b_exit(status: number): number {
  return status;
}

export function exitCommand(code?: number): never {
  __js2b_exit((code ?? 0) & 255);
  throw new Error("process.exit() came back");
}
