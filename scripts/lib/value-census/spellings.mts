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
  for (const row of rows) found.set(row.text, [...(found.get(row.text) ?? []), row]);
  return found;
};

const said = ({ answer, why }: CensusRow): string => `${answer} ${why}`.trim();

const codeDiffers = (pair: Pair): boolean =>
  compiled(pair).length === 2 && (pair[0].code === "proven") !== (pair[1].code === "proven");

export function sameAnswers(first: readonly CensusRow[], second: readonly CensusRow[]): Spelling {
  const others = byText(second);
  const texts = [...byText(first)];
  const pairs = texts.flatMap(([text, rows]): Pair[] => {
    const alike = others.get(text) ?? [];
    return alike.length === rows.length ? rows.map((row, at) => [row, alike[at]!] as const) : [];
  });
  const differing = pairs.filter(([one, other]) => said(one) !== said(other));
  const isUnreached = (pair: Pair): boolean => pair.some(({ answer }) => answer === "unreached");
  return {
    pairs: pairs.length,
    unpaired: texts.reduce((sum, [, rows]) => sum + rows.length, 0) - pairs.length,
    unreached: differing.filter(isUnreached).length,
    different: differing
      .filter((pair) => !isUnreached(pair))
      .map(([one, other]) => `${one.place} ${one.text}: ${said(one)}, and at ${other.place}: ${said(other)}`),
    codeDiffers: pairs.filter(codeDiffers).length,
  };
}

/** What the comparison says on the command line, and why the command fails with it. `names`: of the two spellings. */
export function spellingSaid(
  spelling: Spelling,
  [first, second]: readonly [string, string],
): { readonly head: string; readonly failure?: string } {
  const { pairs, unpaired, unreached, different, codeDiffers } = spelling;
  const head =
    `${second} against ${first}: ${pairs} places paired by their text, ${unpaired} without a pair; ` +
    `${different.length} with another answer, ${unreached} that only one spelling gets to, ` +
    `${codeDiffers} where the finished code proves only one of the two`;
  if (pairs === 0) return { head, failure: `no place of ${second} is paired with one of ${first}` };
  if (different.length === 0) return { head };
  return { head, failure: `${different.length} places of ${second} have another answer than in ${first}` };
}
