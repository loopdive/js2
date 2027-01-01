// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Whether the answers depend on how a program is spelled: the census of one spelling against that of another.
// The two files have their operations at other places, so a row is paired with the one of the same whole text, in the
// order of the files. A text that the two do not have equally often is left out, and listed for each of them: a
// spelling changes the text of every operation around what it spells otherwise. What the finished code made of a place
// is no part of the pairing: the compiler leaves out other places in each spelling.
import type { CensusRow } from "./census.mts";
import { compiled } from "./table.mts";

export interface Spelling {
  readonly pairs: number;
  /** One line for each row without a pair: those of the first spelling, and those of the second. */
  readonly unpaired: readonly [readonly string[], readonly string[]];
  /** The pairs with two answers of which one is that no value gets there: the code does not run in one spelling. */
  readonly unreached: number;
  /** One line for each other pair with two answers. */
  readonly different: readonly string[];
  /** In how many of the pairs that the finished code has both places of, it proves the one and not the other. */
  readonly codeDiffers: number;
}

type Pair = readonly [CensusRow, CensusRow];

const byText = (rows: readonly CensusRow[]): Map<string, CensusRow[]> => {
  const found = new Map<string, CensusRow[]>();
  for (const row of rows) found.set(row.whole, [...(found.get(row.whole) ?? []), row]);
  return found;
};

const said = ({ answer, why }: CensusRow): string => `${answer} ${why}`.trim();

const codeDiffers = (pair: Pair): boolean =>
  compiled(pair).length === 2 && (pair[0].code === "proven") !== (pair[1].code === "proven");

export function sameAnswers(first: readonly CensusRow[], second: readonly CensusRow[]): Spelling {
  const [ones, others] = [byText(first), byText(second)];
  const isPaired = ({ whole }: CensusRow): boolean => ones.get(whole)?.length === others.get(whole)?.length;
  const pairs = [...ones.values()].flatMap((rows): Pair[] =>
    isPaired(rows[0]!) ? rows.map((row, at) => [row, others.get(row.whole)![at]!] as const) : [],
  );
  const unpaired = (rows: readonly CensusRow[]): string[] =>
    rows.filter((row) => !isPaired(row)).map(({ place, text }) => `${place} ${text}`);
  const differing = pairs.filter(([one, other]) => said(one) !== said(other));
  const isUnreached = (pair: Pair): boolean => pair.some(({ answer }) => answer === "unreached");
  return {
    pairs: pairs.length,
    unpaired: [unpaired(first), unpaired(second)],
    unreached: differing.filter(isUnreached).length,
    different: differing
      .filter((pair) => !isUnreached(pair))
      .map(([one, other]) => `${one.place} ${one.text}: ${said(one)}, and at ${other.place}: ${said(other)}`),
    codeDiffers: pairs.filter(codeDiffers).length,
  };
}
