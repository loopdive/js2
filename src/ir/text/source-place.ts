// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** A place in the source, with the beginning of its code. */
export interface SourcePlace {
  readonly file: string;
  readonly line: number;
  /** From 1. */
  readonly column: number;
  readonly code: string;
}

export const INDENT = " ".repeat(10);

export const percent = (share: number): string => `${(share * 100).toFixed(1)} %`;
export const at = ({ file, line }: SourcePlace): string => `${file}:${line}`;

/** A place with its share of a whole, then `details` below it. */
export const placeLines = (
  share: number,
  place: SourcePlace,
  details: readonly string[],
  fix: string | undefined,
): string[] => [
  `${percent(share).padStart(8)}  ${at(place)}  ${place.code}`,
  ...[...details, ...(fix ? [`fix: ${fix}`] : [])].map((line) => `${INDENT}${line}`),
];
