// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9974) What makes a program slow to compile: the code on which js2 spends the most work while it finds out where each
// value of the program can go.
import { percent, placeLines, type SourcePlace } from "./source-place.js";

export interface AnalysisCost {
  /** Why the code is that much work. */
  readonly what: string;
  readonly place: SourcePlace;
  /** Its part of the work for the whole program, from 0 to 1. Another version of js2 can divide the work differently. */
  readonly share: number;
  /** Its part of the source text, without the functions in it. */
  readonly ofSource?: number;
  readonly fix?: string;
}

export interface AnalysisCosts {
  /** The one that costs the most first; none for a program that takes little work. */
  readonly costs: readonly AnalysisCost[];
  /** It is more work than js2 puts into a compile, which then goes on without the answers. */
  readonly isOverLimit: boolean;
}

const LISTED = 5;

const costLines = ({ what, place, share, ofSource, fix }: AnalysisCost): string[] => {
  const size = ofSource === undefined ? "" : `; without the functions in it, it is ${percent(ofSource)} of the source`;
  return placeLines(share, place, [`${what}${size}`], fix);
};

/** The lines of the report, none where there is nothing to tell. */
export function analysisCostLines({ costs, isOverLimit }: AnalysisCosts): string[] {
  const limit = isOverLimit
    ? [
        "Following the values through this program is more work than js2 puts into a compile. It gives up, and the objects",
        "of the program get no fixed layout, so their properties are looked up by name.",
      ]
    : [];
  const listed =
    costs.length > 0
      ? [
          "Slow to compile, by the share of the work that it takes to follow the values through the program:",
          ...costs.slice(0, LISTED).flatMap(costLines),
        ]
      : [];
  return [...limit, ...listed];
}
