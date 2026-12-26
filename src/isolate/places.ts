// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type * as TS from "typescript";

/** A place in the sources. */
export interface Place {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export function placeOf(node: TS.Node): Place {
  const source = node.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(node.getStart());
  return { file: source.fileName, line: line + 1, text: node.getText() };
}

export function refuseAt(node: TS.Node, reason: string): never {
  const { file, line } = placeOf(node);
  throw new Error(`${file}:${line}: ${reason}`);
}
