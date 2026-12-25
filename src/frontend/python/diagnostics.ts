// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
export interface PythonPosition {
  /** 1-based. */
  readonly line: number;
  /** 1-based. */
  readonly column: number;
}

/** A program that is no Python, or that uses what this frontend does not compile. It never compiles to something else. */
export class PythonCompileError extends Error {
  constructor(
    readonly detail: string,
    readonly position: PythonPosition,
  ) {
    super(`line ${position.line}, column ${position.column}: ${detail}`);
    this.name = "PythonCompileError";
  }
}

export function refuse(detail: string, at: { readonly position: PythonPosition }): never {
  throw new PythonCompileError(detail, at.position);
}
