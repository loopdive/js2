// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9864) The unknowns of a program: the few places that keep the compiler from knowing something, each with all that
// follows from it. `slow-spots.ts` lists what follows, place by place.

/** A place in the source, with the beginning of its code. */
export interface SourcePlace {
  readonly file: string;
  readonly line: number;
  /** From 1. */
  readonly column: number;
  readonly code: string;
}

/** What an unknown costs. A share is a part of the whole, from 0 to 1. */
export type UnknownEffect =
  /** Work at run time: a share of the estimated cost of all slow places. */
  | { readonly kind: "slows"; readonly share: number; readonly count: number; readonly reaches: readonly string[] }
  /** Unused functions and classes that stay in the module: a share of the text of the source. */
  | { readonly kind: "keeps"; readonly share: number; readonly count: number };

export interface Unknown {
  /** What the compiler does not know. */
  readonly what: string;
  /** Where that is. The effect goes away only once all of them are gone. */
  readonly places: readonly SourcePlace[];
  readonly effect: UnknownEffect;
  readonly fix?: string;
}

/** Waits that follow each other although none uses what an earlier one gave. */
export interface IndependentAwaits {
  readonly place: SourcePlace;
  /** The lines of the waits. */
  readonly lines: readonly number[];
  /** The same waits at once, where that is one line. */
  readonly together?: string;
}

export interface UnknownsReport {
  /** The one that costs the most first. */
  readonly unknowns: readonly Unknown[];
  /** The compiler could not follow the values through the program, so those without a known type have no origin here. */
  readonly isUntraced: boolean;
  readonly awaits: readonly IndependentAwaits[];
}

const LISTED = 10;
const PLACES = 3;
const NO_COST = 0.0005;

const percent = (share: number): string => `${(share * 100).toFixed(1)} %`;
const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
const at = ({ file, line }: SourcePlace): string => `${file}:${line}`;
const indent = " ".repeat(10);

function effectLines({ effect }: Unknown): string[] {
  if (effect.kind === "keeps")
    return [`keeps up to ${plural(effect.count, "function or class", "functions and classes")} that nothing else uses`];
  const reaches = effect.reaches.length > 0 ? `, through ${effect.reaches.join(", ")}` : "";
  return [`slows ${plural(effect.count, "place")}${reaches}`];
}

function unknownLines(unknown: Unknown): string[] {
  const { what, places, effect, fix } = unknown;
  const [first, ...others] = places;
  return [
    `${percent(effect.share).padStart(8)}  ${at(first!)}  ${first!.code}`,
    `${indent}${what}`,
    ...effectLines(unknown).map((line) => `${indent}${line}`),
    ...(others.length > 0
      ? [
          `${indent}the same at ${others.slice(0, PLACES).map(at).join(", ")}${others.length > PLACES ? ` and ${others.length - PLACES} more` : ""}: only without all of them does this go away`,
        ]
      : []),
    ...(fix ? [`${indent}fix: ${fix}`] : []),
  ];
}

const awaitLines = ({ place, lines, together }: IndependentAwaits): string[] => [
  `${indent}${place.file}, lines ${lines.join(", ")}: no call names what an earlier one gave`,
  ...(together ? [`${indent}  ${together}`] : []),
];

export function formatUnknowns({ unknowns, isUntraced, awaits }: UnknownsReport): string {
  const listed = unknowns.filter(({ effect }) => effect.share >= NO_COST);
  const rest = listed.length - LISTED;
  const none = isUntraced ? [] : ["unknowns: none that slows the program down or keeps unused code in it"];
  const known =
    listed.length === 0
      ? none
      : [
          "Unknowns, by what follows from each: the share of the estimated cost of slow places that would go at most, or of",
          "the source text for unused code that stays.",
          ...listed.slice(0, LISTED).flatMap(unknownLines),
          ...(rest > 0 ? [`${indent}and ${rest} more`] : []),
        ];
  const untraced = isUntraced
    ? [
        "js2 can not follow the values through this program as a whole, so it can not say where unknown types come from.",
      ]
    : [];
  const waits =
    awaits.length === 0
      ? []
      : [
          "",
          "Waits that could run at the same time. js2 never changes their order, because others can see it. Do it only if",
          "no call needs an earlier one to be done:",
          ...awaits.flatMap(awaitLines),
        ];
  return `${[...known, ...untraced, ...waits].join("\n")}\n`;
}
