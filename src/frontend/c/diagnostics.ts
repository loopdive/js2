// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the frontend says about a C program that it does not translate. */
export interface CPosition {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export class CCompileError extends Error {
  override readonly name = "CCompileError";
  constructor(
    detail: string,
    readonly position: CPosition,
  ) {
    super(`${position.file}:${position.line}:${position.column}: ${detail}`);
  }
}

export function refuse(detail: string, { position }: { readonly position: CPosition }): never {
  throw new CCompileError(detail, position);
}
