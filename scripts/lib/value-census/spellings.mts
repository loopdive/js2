// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Whether the answers depend on how a program is spelled: the census of one spelling against that of another.
// The two files have their operations at other places, so a row is paired with the one of the same text, in the order
// of the files. A text that the two do not have equally often is left out, and counted. What the finished code made of
// a place is no part of the pairing: the compiler leaves out other places in each spelling.
import type { CensusRow } from "./census.mts";
import { compiled } from "./table.mts";

export interface Spelling {
  readonly pairs: number;
  /** The rows of the first spelling that have no pair. */
  readonly unpaired: number;
  /** One line for each pair with two answers. */
  readonly different: readonly string[];
  /** In how many of the pairs that the finished code has both places of, it proves the one and not the other. */
  readonly codeDiffers: number;
}

const byText = (rows: readonly CensusRow[]): Map<string, CensusRow[]> => {
  const found = new Map<string, CensusRow[]>();
  for (const row of rows) found.set(row.text, [...(found.get(row.text) ?? []), row]);
  return found;
};

const said = ({ answer, why }: CensusRow): string => `${answer} ${why}`.trim();

const codeDiffers = (pair: readonly [CensusRow, CensusRow]): boolean =>
  compiled(pair).length === 2 && (pair[0].code === "proven") !== (pair[1].code === "proven");

export function sameAnswers(first: readonly CensusRow[], second: readonly CensusRow[]): Spelling {
  const others = byText(second);
  const texts = [...byText(first)];
  const pairs = texts.flatMap(([text, rows]) => {
    const alike = others.get(text) ?? [];
    return alike.length === rows.length ? rows.map((row, at) => [row, alike[at]!] as const) : [];
  });
  return {
    pairs: pairs.length,
    unpaired: texts.reduce((sum, [, rows]) => sum + rows.length, 0) - pairs.length,
    different: pairs
      .filter(([one, other]) => said(one) !== said(other))
      .map(([one, other]) => `${one.place} ${one.text}: ${said(one)}, and at ${other.place}: ${said(other)}`),
    codeDiffers: pairs.filter(codeDiffers).length,
  };
}
