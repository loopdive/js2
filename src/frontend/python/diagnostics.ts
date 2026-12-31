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
    /** Undefined: the file that is being compiled. */
    readonly file?: string,
  ) {
    super(`${file ? `${file}: ` : ""}line ${position.line}, column ${position.column}: ${detail}`);
    this.name = "PythonCompileError";
  }

  in(file: string): PythonCompileError {
    return new PythonCompileError(this.detail, this.position, file);
  }
}

/** What a lambda of the program cannot do with the values that it gets: its own place says more than that of the call. */
export class LambdaCompileError extends PythonCompileError {}

export function refuse(detail: string, at: { readonly position: PythonPosition }): never {
  throw new PythonCompileError(detail, at.position);
}
