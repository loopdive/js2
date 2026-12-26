// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The kinds that a value likely has, by what the code does with it.
import { TYPED_ARRAY_NAMES, type TypedArrayName } from "../../../shared/contracts/value-bridge-abi.js";
import type { Kind, LikelyKind, ValueUses } from "./value-uses.js";

const TYPED_ARRAYS: ReadonlySet<string> = new Set(TYPED_ARRAY_NAMES);

export const isTypedArray = (name: string): name is TypedArrayName => TYPED_ARRAYS.has(name);

/** What is most usual first: where nothing is certain, the first kind that is likely counts. */
const LIKELIEST: readonly LikelyKind[] = ["date", "array", "object", "number", "string", "sequence", "boolean"];

export function withSame(uses: readonly ValueUses[]): ReadonlySet<ValueUses> {
  const all = new Set(uses);
  for (const each of all) for (const same of each.same) all.add(same);
  return all;
}

export function propertiesOf(all: ReadonlySet<ValueUses>): ReadonlyMap<string, ValueUses[]> {
  const properties = new Map<string, ValueUses[]>();
  for (const each of all)
    for (const [name, uses] of each.properties) properties.set(name, [...(properties.get(name) ?? []), uses]);
  return properties;
}

/** What is in a text is a text: only elements that are used in another way tell of a list. */
function sequenceOf(all: ReadonlySet<ValueUses>): Kind {
  const elements = withSame([...all].flatMap((each) => each.elements ?? []));
  if ([...elements].some(({ isBits }) => isBits)) return "Uint8Array";
  const kinds = kindsOf(elements, propertiesOf(elements).size > 0);
  return kinds.size === 0 || (kinds.size === 1 && kinds.has("string")) ? "string" : "array";
}

/** None where the uses tell nothing. The nearest ones count, since the links between uses are guesses too. */
export function kindsOf(all: ReadonlySet<ValueUses>, hasProperties: boolean): ReadonlySet<Kind> {
  const certain = new Set([...all].find((each) => each.certain.size > 0)?.certain);
  // Typed arrays have most methods of a list, and other properties beside.
  if ([...certain].some(isTypedArray)) certain.delete("array");
  else if (hasProperties && !certain.has("array")) certain.add("object");
  if (certain.size > 0) return certain;
  const likely = [...all].find((each) => each.likely.size > 0)?.likely;
  const first = LIKELIEST.find((kind) => likely?.has(kind));
  if (first === "sequence") return new Set([sequenceOf(all)]);
  return new Set(first ? [first] : []);
}
