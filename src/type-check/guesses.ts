// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Types for the places where nothing is certain: what the analysis finds in a program that is complete by
// guesses, and where it is lost there too, what the code does with the value.
import type ts from "typescript";
import { ARRAY, isPrimitive, OBJECT } from "../ir/analysis/object-flow/known.js";
import type { TypedArrayName } from "../shared/contracts/value-bridge-abi.js";
import { isTypedArray, kindsOf, propertiesOf, withSame } from "../ir/analysis/value-uses/guessed-kinds.js";
import { UseGraph } from "../ir/analysis/value-uses/use-graph.js";
import type { Kind, ValueUses } from "../ir/analysis/value-uses/value-uses.js";
import type { Analysis, CheckedPlace } from "./check-types.js";
import { placesOf } from "./places.js";

/** `places`: of each file, by its name. `guessed` has the same ones in each. */
export function addGuesses(places: ReadonlyMap<string, CheckedPlace[]>, guessed: Analysis): void {
  const graph = new UseGraph(guessed);
  for (const source of guessed.modules.sources) {
    const proven = places.get(guessed.nameOfFile(source));
    if (!proven) continue;
    // What the guesses add to a file stands at its end.
    placesOf(source, guessed)
      .slice(0, proven.length)
      .forEach(({ place, node }, index) => {
        proven[index] = withGuess(proven[index]!, place, () => typesByUse(graph.ofNode(node)));
      });
  }
}

function withGuess(place: CheckedPlace, { state, type }: CheckedPlace, byUse: () => string[]): CheckedPlace {
  const isNarrower = place.state === "several" && state === "one";
  if (isNarrower) return { ...place, state: "guessed", type, unknown: { reason: `one of ${place.type}` } };
  if (!place.unknown) return place;
  const isFound = state === "one" || state === "several";
  const values = state === "unused" ? [] : type.split(" | ").filter((each) => !/^(?:undefined|null)?$/.test(each));
  const isComplete = isFound && values.length > 0;
  const guess = isComplete ? type : likeliest(values, byUse()) || (isFound ? type : "");
  return guess === "" ? place : { ...place, state: "guessed", type: guess };
}

/** Beside something unknown, more types than this tell nothing. */
const MAX_FOUND = 2;

/** `values`: the types that some of the values have. */
function likeliest(values: readonly string[], byUse: readonly string[]): string {
  const fitting = byUse.flatMap((type) => {
    const same = values.filter((each) => each === type || (type === OBJECT && isObject(each)));
    return same.length > 0 ? same : [type];
  });
  const types = byUse.length > 0 ? fitting : values.length <= MAX_FOUND ? values : [];
  return [...new Set(types)].sort().join(" | ");
}

const isObject = (type: string): boolean => !isPrimitive(type) && type !== ARRAY && type !== "Function";

const TYPE_NAMES: Readonly<Record<Exclude<Kind, TypedArrayName>, string>> = {
  number: "number",
  string: "string",
  boolean: "boolean",
  array: ARRAY,
  object: OBJECT,
  function: "Function",
  date: "Date",
};

/** The types that a value with the uses likely has, as the analysis names them. */
function typesByUse(uses: ValueUses): string[] {
  const all = withSame([uses]);
  return [...kindsOf(all, propertiesOf(all).size > 0)].map((kind) => (isTypedArray(kind) ? kind : TYPE_NAMES[kind]));
}
