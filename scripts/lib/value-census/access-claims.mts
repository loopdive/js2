// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a member access when the program runs: its key is one that `keysOf` names, each
// value that gets there finds the property at one of the places that `accessOf` names, and the access runs an accessor
// of the program only where `accessOf` says that it can.
import type { ArrayKind } from "../../../src/ir/analysis/object-flow/array-forms.ts";
import { type Known, objectsOf } from "../../../src/ir/analysis/object-flow/known.ts";
import { type AbstractObject, isIndexName } from "../../../src/ir/analysis/object-flow/objects.ts";
import type { Access } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { isStoreOnlyTarget, isStoreTarget } from "../../../src/shared/binding-writes.ts";
import { type Looked, lookedUp, TRAPPED } from "../run-lookup.mts";
import { holdsElement, isNative, shown } from "../run-values.mts";
import { type AccessAnswer, ANY_ELEMENT, type Found } from "./answers.mts";
import type { Checking } from "./checking.mts";
import type { Claimed } from "./instances.mts";
import { type Held, HOLDS, isNullish, named, reaches, RUNS, type Seen, UNSEEN, UNTOLD } from "./probes.mts";
import { atMember, isOnPath } from "./run-members.mts";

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
  readonly isRead: boolean;
  readonly isStore: boolean;
  readonly found: Looked | undefined;
}

const isAccessor = (found: Looked | undefined): boolean => found !== undefined && !("value" in found.has);

/** Whether the access runs an accessor of the program: the getter that a read finds, or the setter that a store does. */
function runsAccessor({ isRead, isStore, found }: Met): boolean {
  const { get, set } = found?.has ?? {};
  return [isRead && get, isStore && set].some((fn) => typeof fn === "function" && !isNative(fn));
}

/**
 * Why the lookup does not end in a field of the layouts; undefined where it can. A field is a place of the object
 * itself: a read finds it there, or nothing before it is stored, or above only what the layout says that it starts with.
 */
function whyNoField({ layouts }: Claimed, { key, isRead, found }: Met): string | undefined {
  if (isAccessor(found)) return `finds an accessor for ${key}`;
  const startsAbove = layouts.some(({ fields }) => fields.some((field) => field.name === key && field.isInherited));
  const isAbove = found !== undefined && !found.isOwn && isRead;
  return isAbove && !startsAbove ? `finds ${key} above it, where no layout says that the field starts` : undefined;
}

export function accessClaims(checking: Checking): (node: Access) => Held {
  const { known, answers, births, realm, instances, arrays } = checking;
  /** Why the value is no array of the kind in which a read finds an element of the kind; undefined where it is one. */
  const whyNotInArray = (kind: ArrayKind, { value, key, isRead, found }: Met): string | undefined => {
    const isHeld = isRead && isIndexName(key) && found?.isOwn && "value" in found.has;
    const isOther = isHeld && !holdsElement(kind, found.has.value);
    return arrays.whyNot(kind, value) ?? (isOther ? `has ${shown(found.has.value)} at ${key}` : undefined);
  };

  /** Undefined where the run does not know which of its objects is the one of the analysis. */
  const isInObject = (at: AbstractObject, where: "slot" | "accessor" | "prototype", met: Met): boolean | undefined => {
    const { value, isRead, found } = met;
    // An accessor answers the access in place of a value that an object holds, and a value that has the property
    // itself does not find it above.
    if (where === "accessor" ? !isAccessor(found) : isAccessor(found) || (where === "prototype" && found?.isOwn))
      return false;
    const one = births.of(at);
    if (one === undefined) return undefined;
    // A store gives the object that it is made to the property, whatever is above.
    if (where === "slot" && !isRead) return value === one;
    // Before the object has the property, a read that comes by it finds nothing.
    return found ? found.holder === one : isOnPath(realm, one, value);
  };

  /** Whether the value finds the property at the place; undefined where the run cannot tell. */
  const isAt = (place: Elsewhere, met: Met): boolean | undefined => {
    if (place.in === "element")
      return place.at === "String" ? typeof met.value === "string" : !whyNotInArray(place.at, met);
    if (place.in === "built-in") {
      const member = realm.builtIn(place.at);
      const { has } = met.found ?? {};
      return member === undefined ? undefined : has !== undefined && (has.value ?? has.get) === member;
    }
    return place.at === "absent" ? !met.found : isInObject(place.at, place.in, met);
  };

  /** Why the value is at none of the places, for the kind of place that is nearest to what it is. */
  const whyNowhere = ({ elsewhere }: Answered, met: Met, asInstance: string | undefined): string => {
    const kinds = elsewhere.flatMap((place) => (place.in === "element" && place.at !== "String" ? [place.at] : []));
    const asArray = Array.isArray(met.value) || ArrayBuffer.isView(met.value) ? kinds[0] : undefined;
    if (asArray) return ` (as an array, it ${whyNotInArray(asArray, met)})`;
    return asInstance ? ` (as an instance, it ${asInstance})` : "";
  };

  /** What a value that is not null or undefined says of the places of its key. */
  const said = (answer: Answered, met: Met): Seen => {
    const { found, claimed, elsewhere } = answer;
    const told = elsewhere.map((place) => isAt(place, met));
    if (told.includes(true)) return HOLDS;
    const canBeElsewhere = told.includes(undefined);
    const why = claimed && (instances.whyNot(met.value, claimed) ?? whyNoField(claimed, met));
    if (claimed && !why) {
      // An object that can also be at a place which the run cannot tell need not be one of the layouts for good.
      if (!canBeElsewhere) instances.keep(met.value as object, claimed);
      return HOLDS;
    }
    if (canBeElsewhere) return UNTOLD;
    const places = found.map((place) => place.in).join(", ") || "nothing";
    return `is ${named(met.value)} with ${met.key} in none of: ${places}${whyNowhere(answer, met, why)}`;
  };

  /** Whether a value of the analysis is one of a library that the run does not have. */
  const isElsewhere = (value: Known): boolean =>
    objectsOf(value).some(({ origin: { at } }) => typeof at !== "string" && !realm.runs(at));

  return (node) => {
    const receiver = known.expression(node.expression);
    const keys = answers.keysOf(node);
    if (!keys) return [];
    if (isElsewhere(receiver)) return UNSEEN;
    const isRead = !isStoreOnlyTarget(node);
    /** The name that the answers have the key of the run under, where they name it. */
    const nameOf = (key: string): string | undefined =>
      keys.includes(key) ? key : isIndexName(key) && keys.includes(ANY_ELEMENT) ? ANY_ELEMENT : undefined;
    const answerOf = new Map<string, Answered>();
    const answerAt = (name: string): Answered => {
      if (!answerOf.has(name)) {
        const answer = answers.accessOf(receiver, name, isRead);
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
      const name = nameOf(key);
      if (name === undefined) return `has the key ${key}, which the answer does not name`;
      const answer = answerAt(name);
      if (isNullish(value)) return answer.mayBeNullish ? UNTOLD : `is ${named(value)}`;
      // Only its class can look at a private name.
      if (key.startsWith("#")) return UNTOLD;
      const found = lookedUp(realm.toObject(value), key);
      const isOpen = answer.unknown.length > 0;
      // An answer that leaves nothing open, or says that no code runs, is wrong of what only the traps of a proxy say.
      if (found === TRAPPED)
        return isOpen && answer.canRunCode
          ? UNTOLD
          : `looks up ${key} in a proxy, which the answer does not leave open`;
      const met: Met = { value, key, isRead, isStore: isStoreTarget(node), found };
      if (!answer.canRunCode && runsAccessor(met)) return `runs an accessor of the program for ${key}`;
      return isOpen ? UNTOLD : said(answer, met);
    });
  };
}
