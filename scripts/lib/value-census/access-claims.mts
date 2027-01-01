// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a member access when the program runs: each value that gets there finds the
// property at one of the places that `accessOf` names.
import type { ArrayKind } from "../../../src/ir/analysis/object-flow/array-forms.ts";
import { type Known, objectsOf } from "../../../src/ir/analysis/object-flow/known.ts";
import { type AbstractObject, canMeet, isIndexName } from "../../../src/ir/analysis/object-flow/objects.ts";
import type { Access } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import { isStoreOnlyTarget } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import { holdsElement, isArrayOf } from "../run-values.mts";
import { type AccessAnswer, ANY_ELEMENT, type Found } from "./answers.mts";
import type { Claimed } from "./instances.mts";
import { HOLDS, isNullish, named, type Probe, type Seen, UNTOLD } from "./probes.mts";
import { atMember, type Checking, isOnPath, type Looked, lookedUp, reaches, RUNS } from "./run-members.mts";

type Elsewhere = Exclude<Found, { readonly in: "field" }>;

/** The answer for one key, with its places in fields apart: the objects of a layout are told in another way. */
interface Answered extends AccessAnswer {
  readonly claimed: Claimed | undefined;
  readonly elsewhere: readonly Elsewhere[];
}

/** An access as one value of the run meets it. `found`: where the lookup of the key ends before the access. */
interface Met {
  readonly value: unknown;
  readonly key: string;
  readonly isStore: boolean;
  readonly found: Looked | undefined;
}

export function accessClaims(checking: Checking): (node: Access) => readonly Probe[] {
  const { known, answers, births, realm, instances } = checking;
  /** Whether the value is an array of the kind, and the element that a read finds in it is one of the kind. */
  const isInArray = (kind: ArrayKind, { value, key, isStore, found }: Met): boolean => {
    if (!isArrayOf(kind, value)) return false;
    const isHeld = !isStore && isIndexName(key) && found?.isOwn && "value" in found.has;
    return !isHeld || holdsElement(kind, found.has.value);
  };

  /** Undefined where the run does not know which of its objects is the one of the analysis. */
  const isInObject = (at: AbstractObject, where: "slot" | "accessor" | "prototype", met: Met): boolean | undefined => {
    const { value, isStore, found } = met;
    // A value that has the property itself does not find it above.
    if (where === "accessor" ? !found || "value" in found.has : where === "prototype" && found?.isOwn) return false;
    const one = births.of(at);
    if (one === undefined) return undefined;
    // A store gives the object that it is made to the property, whatever is above.
    if (where === "slot" && isStore) return value === one;
    // Before the object has the property, a read that comes by it finds nothing.
    return found ? found.holder === one : isOnPath(realm, one, value);
  };

  /** Whether the value finds the property at the place; undefined where the run cannot tell. */
  const isAt = (place: Elsewhere, met: Met): boolean | undefined => {
    if (place.in === "element") return place.at === "String" ? typeof met.value === "string" : isInArray(place.at, met);
    if (place.in === "built-in") {
      const member = realm.builtIn(place.at);
      const { has } = met.found ?? {};
      return member === undefined ? undefined : has !== undefined && (has.value ?? has.get) === member;
    }
    return place.at === "absent" ? !met.found : isInObject(place.at, place.in, met);
  };

  /** What a value that is not null or undefined says of the places of its key. */
  const said = ({ found, claimed, elsewhere }: Answered, met: Met): Seen => {
    const told = elsewhere.map((place) => isAt(place, met));
    if (told.includes(true)) return HOLDS;
    const canBeElsewhere = told.includes(undefined);
    const why = claimed && instances.whyNot(met.value, claimed);
    if (claimed && !why) {
      // An object that can also be at a place which the run cannot tell need not be one of the layouts for good.
      if (!canBeElsewhere) instances.keep(met.value as object, claimed);
      return HOLDS;
    }
    if (canBeElsewhere) return UNTOLD;
    const places = found.map((place) => place.in).join(", ") || "nothing";
    return `is ${named(met.value)} with ${met.key} in none of: ${places}${why ? ` (as an instance, it ${why})` : ""}`;
  };

  /** Whether a value of the analysis is one of a library that the run does not have. */
  const isElsewhere = (value: Known): boolean =>
    objectsOf(value).some(({ origin: { at } }) => typeof at !== "string" && !realm.runs(at));

  return (node) => {
    const receiver = known.expression(node.expression);
    if (!answers.keysOf(node) || isElsewhere(receiver)) return [];
    const isStore = isStoreOnlyTarget(node);
    const spelt = ts.isElementAccessExpression(node) && spelledKey(node) === undefined ? known.keysOf(node) : undefined;
    const answerOf = new Map<string, Answered>();
    const answerAt = (key: string): Answered => {
      const name = isIndexName(key) ? ANY_ELEMENT : key;
      if (!answerOf.has(name)) {
        const answer = answers.accessOf(receiver, name, !isStore);
        const layouts = answer.found.flatMap((place) => (place.in === "field" ? [place.at] : []));
        const elsewhere = answer.found.filter((place): place is Elsewhere => place.in !== "field");
        answerOf.set(name, {
          ...answer,
          claimed: layouts.length > 0 ? instances.claim(layouts) : undefined,
          elsewhere,
        });
      }
      return answerOf.get(name)!;
    };
    return atMember(realm, node, (value, key) => {
      if (!reaches(receiver)) return RUNS;
      if (spelt && !spelt.some((each) => canMeet(each, key)))
        return `has the key ${key}, which the analysis does not have`;
      const answer = answerAt(key);
      if (isNullish(value)) return answer.mayBeNullish ? UNTOLD : `is ${named(value)}`;
      // Only its class can look at a private name.
      if (answer.unknown.length > 0 || key.startsWith("#")) return UNTOLD;
      return said(answer, { value, key, isStore, found: lookedUp(realm, value, key) });
    });
  };
}
