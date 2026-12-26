// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What rustc accepts and this compiler does not translate. */
export class RustCompileError extends Error {
  override readonly name = "RustCompileError";
}

export function refuse(what: string, functionName: string): never {
  throw new RustCompileError(`${functionName}: ${what} is not supported yet`);
}
