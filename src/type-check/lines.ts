// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Lines and columns of offsets in a text, both from 0.
export interface Position {
  readonly line: number;
  readonly character: number;
}

export class Lines {
  readonly #starts: readonly number[];

  constructor(readonly text: string) {
    this.#starts = [0, ...[...text.matchAll(/\r\n|\n|\r/g)].map(({ index, 0: end }) => index + end.length)];
  }

  positionAt(offset: number): Position {
    let [low, high] = [0, this.#starts.length];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (this.#starts[middle]! <= offset) low = middle;
      else high = middle;
    }
    return { line: low, character: offset - this.#starts[low]! };
  }

  offsetAt({ line, character }: Position): number {
    return (this.#starts[line] ?? this.text.length) + character;
  }

  /** As compilers write it, from 1. */
  label(offset: number): string {
    const { line, character } = this.positionAt(offset);
    return `${line + 1}:${character + 1}`;
  }
}
