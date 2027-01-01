// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The arrays of a run that the answers give a kind. A kind names no code, but the form of an array does. So an
// array that the run saw made is one of a kind where the answers give that kind to what its code makes, and it is held
// to the kinds of its code when the run is over. One that the run did not see made, as a copy is, is told by what it
// holds when a claim meets it.
import { type ArrayKind, isSameArrayKind } from "../../../src/ir/analysis/object-flow/array-forms.ts";
import { ts } from "../../../src/ts-api.ts";
import { differsAtEnd, holdsElement, isArrayOf, shown } from "../run-values.mts";
import type { Births } from "./births.mts";
import type { Checking, Formed } from "./checking.mts";
import { isObject, named, type Realm, type Recorder, type Wrong } from "./probes.mts";

export interface Arrays {
  /** At the code of each form of an array: what it makes, and for a fixed array what that holds then. */
  readonly recorders: readonly Recorder[];
  /** Why the value is no array of the kind, as far as the run can tell when a claim meets it; undefined where it is one. */
  whyNot(kind: ArrayKind, value: unknown): string | undefined;
  /** What the arrays that the run saw made have when it is over that none of their kinds says. */
  wrongAtEnd(): readonly Wrong[];
}

/** How many elements of an array are looked at each time that a claim meets it. */
const MOST_ELEMENTS = 16;
/** How many arrays of one code are kept until the run is over, so that a loop of the program does not fill the memory. */
const MOST_KEPT = 16;

const said = ({ form, elements }: ArrayKind): string => `${form} array of ${elements}`;

/** What a code made, and for a fixed array what that held then. */
interface Kept {
  readonly value: unknown;
  readonly before?: readonly unknown[];
}

export function arraysOf(births: Births, realm: Realm, objectsAt: Checking["objectsAt"]): Arrays {
  /** The kinds of the arrays that each code makes: one for each context in which the answers give them a kind. */
  const kindOf = ({ form }: Formed): ArrayKind[] => (form?.form === "array" ? [form.kind] : []);
  const kindsAt = new Map([...objectsAt].map(([maker, objects]) => [maker, objects.flatMap(kindOf)] as const));
  const kept = new Map<ts.Node, Kept[]>();
  const recorders = [...kindsAt].flatMap(([maker, kinds]): Recorder[] => {
    // Where one context has no kind, an array of the code need not be of any.
    const haveAllKinds = kinds.length > 0 && kinds.length === objectsAt.get(maker)!.length;
    if (!haveAllKinds || !ts.isExpression(maker) || !realm.sees(maker)) return [];
    const here: Kept[] = [];
    kept.set(maker, here);
    const isFixed = kinds.some(({ form }) => form === "fixed");
    // A call can give null in place of its array, or an array that other code made.
    const note = (value: unknown): void => {
      if (here.length >= MOST_KEPT || !isObject(value) || births.makerOf(value) !== maker) return;
      here.push({ value, before: isFixed && Array.isArray(value) ? Array.prototype.slice.call(value) : undefined });
    };
    return [{ at: maker, note }];
  });

  /** What the first elements of a list hold that its kind cannot. */
  const wrongElement = (kind: ArrayKind, elements: ArrayLike<unknown>): string | undefined => {
    for (let at = 0; at < Math.min(elements.length, MOST_ELEMENTS); at++) {
      const has = Object.getOwnPropertyDescriptor(elements, at);
      if (has && "value" in has && !holdsElement(kind, has.value)) return `has ${shown(has.value)} at ${at}`;
    }
    return undefined;
  };

  return {
    recorders,
    whyNot(kind, value) {
      if (!isArrayOf(kind, value)) return `is ${named(value)}, no ${said(kind)}`;
      const maker = births.makerOf(value as object);
      const made = maker && (kindsAt.get(maker) ?? []);
      if (made && !made.some((each) => isSameArrayKind(each, kind)))
        return `was made as ${made.map(said).join(" or ") || "an array of no kind"}, and is met as a ${said(kind)}`;
      const wrong = kind.form === "typed" ? undefined : wrongElement(kind, value as ArrayLike<unknown>);
      return wrong && `${wrong}, in a ${said(kind)}`;
    },
    wrongAtEnd: () =>
      [...kept].flatMap(([maker, arrays]) => {
        const kinds = kindsAt.get(maker)!;
        return arrays.flatMap(({ value, before }): Wrong[] => {
          const found = kinds.map((kind) => differsAtEnd(kind, value, kind.form === "fixed" ? before : undefined));
          const what = `makes a ${said(kinds[0]!)} that ${found[0]} when the run is over`;
          return found.every((difference) => difference) ? [{ at: maker, what }] : [];
        });
      }),
  };
}
