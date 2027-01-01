// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The objects of a run that a claim took for those of a layout. A layout names the code that makes its
// objects, so an object counts by who made it (`births.mts`), and by its fields only where the run did not see it
// made: two layouts with the same fields are one to the run then, and the result says how many objects that were.
import type { SealedLayout } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { differsFromAll } from "../run-values.mts";
import type { Births } from "./births.mts";
import { isObject, named, type Wrong } from "./probes.mts";

/** The layouts that a claim names, and the objects that it took for one of them. */
export interface Claimed {
  readonly layouts: readonly SealedLayout[];
  readonly taken: Set<object>;
}

export interface Instances {
  /** One for all the claims that name the same layouts. */
  claim(layouts: readonly SealedLayout[]): Claimed;
  /**
   * Why the value is none of the claim's objects, as far as the run can tell while its constructor may still run;
   * undefined where it is one.
   */
  whyNot(value: unknown, claimed: Claimed): string | undefined;
  /** Holds the object to the claim until the run is over: then its constructor is done, and who made it is known. */
  keep(value: object, claimed: Claimed): void;
  /** How many of the kept objects the run did not see made, so that their fields alone told them. */
  byFieldsAlone(): number;
  /** What is wrong with the kept objects, once the run is over. */
  wrongAtEnd(): readonly Wrong[];
}

export function instancesOf(births: Births): Instances {
  const claims = new Map<string, Claimed>();
  const ids = new Map<SealedLayout, number>();
  const idOf = (layout: SealedLayout): number => {
    if (!ids.has(layout)) ids.set(layout, ids.size);
    return ids.get(layout)!;
  };
  /** What the object has that none of its layouts says: those of the code that made it, where the run saw that. */
  const differs = (value: object, { layouts }: Claimed, isDone: boolean): string | undefined => {
    const maker = births.makerOf(value);
    const own = maker ? layouts.filter(({ declaration }) => declaration === maker) : layouts;
    return own.length > 0 ? differsFromAll(own, value, isDone) : "was made by other code than its layouts name";
  };
  const namesOf = ({ layouts }: Claimed): string => [...new Set(layouts.map(({ name }) => name))].join(" or ");

  return {
    claim(layouts) {
      const key = layouts.map(idOf).sort().join();
      if (!claims.has(key)) claims.set(key, { layouts, taken: new Set() });
      return claims.get(key)!;
    },
    whyNot: (value, claimed) => (isObject(value) ? differs(value, claimed, false) : `is ${named(value)}`),
    keep: (value, { taken }) => void taken.add(value),
    byFieldsAlone() {
      const alone = new Set<object>();
      for (const { taken } of claims.values()) for (const value of taken) if (!births.makerOf(value)) alone.add(value);
      return alone.size;
    },
    wrongAtEnd: () =>
      [...claims.values()].flatMap((claimed) =>
        [...claimed.taken].flatMap((value): Wrong[] => {
          const difference = differs(value, claimed, true);
          const what = `an object taken for ${namesOf(claimed)} ${difference} when the run is over`;
          return difference ? [{ at: claimed.layouts[0]!.declaration, what }] : [];
        }),
      ),
  };
}
