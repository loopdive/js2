// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a run of the program: for each question of an operation, the values to look at,
// and what has to hold of them. A claim that does not hold would become a wrong result in code that relies on it. Where
// an answer leaves a value open there is no claim, and where the run cannot tell one object from another a value shows
// nothing (`UNTOLD`): neither counts as checked.
import { differsFromAll, fits } from "../../../tests/helpers/type-claims.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { type Known, objectsOf } from "../../../src/ir/analysis/object-flow/known.ts";
import { canMeet, isIndexName } from "../../../src/ir/analysis/object-flow/objects.ts";
import type { SealedLayout } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { type Access, isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import { isStoreOnlyTarget } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import { type AccessAnswer, ANY_ELEMENT, type Answers, type Found } from "./answers.mts";
import type { Births } from "./births.mts";
import { HOLDS, type Probe, type Realm, SEE, type Seen, UNTOLD, type Wrong } from "./probes.mts";
import { answering, askedOf, type Question } from "./questions.mts";

export interface Claims {
  /** The values that show whether the answers to a question hold: none where they claim nothing. */
  of(question: Question): readonly Probe[];
  /** What is wrong with the objects that a claim took for those of a layout, once the run is over. */
  wrongAtEnd(): readonly Wrong[];
}

const RUNS = "runs, and the analysis has no value that gets there";
const named = (value: unknown): string => (Array.isArray(value) ? "an array" : value === null ? "null" : typeof value);
const isNullish = (value: unknown): value is null | undefined => value === undefined || value === null;
const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;
const reaches = (...values: readonly Known[]): boolean => values.every(({ types }) => types.size > 0);

/**
 * The text of a function without what the run puts in, and without what the language leaves out of a method. The
 * helper of the tests has another one: it puts in one kind of call, and none that reads a name.
 */
const bare = (text: string): string =>
  text
    .replace(/^static\s+/, "")
    .replace(new RegExp(`;?${SEE}\\(\\d+,[\\w$]+\\);`, "g"), "")
    .replace(new RegExp(`${SEE}\\w*\\(\\d+,`, "g"), "")
    .replace(/[()\s]/g, "");

interface Looked {
  readonly holder: object;
  readonly isOwn: boolean;
  readonly has: PropertyDescriptor;
}

/** The layouts that an object is claimed to have one of, and the access or value that the claim is of. */
interface Claimed {
  readonly layouts: readonly SealedLayout[];
  readonly at: ts.Node;
}

type Elsewhere = Exclude<Found, { readonly in: "field" }>;

export function claimsOf(known: KnownTypes, answers: Answers, births: Births, realm: Realm): Claims {
  /** The objects that a claim took for one of its layouts: each has to be one still when the run is over. */
  const instances = new Map<object, Claimed>();
  /** Before its constructor is done, an object can still lack fields. */
  const isInstance = (value: unknown, claimed: Claimed): value is object =>
    isObject(value) && differsFromAll(claimed.layouts, value, false) === undefined;

  /** The object in which a lookup of `key` ends, and what it has there. */
  const lookedUp = (value: unknown, key: string): Looked | undefined => {
    const first = realm.toObject(value);
    for (let holder: object | null = first; holder; holder = Object.getPrototypeOf(holder)) {
      const has = Object.getOwnPropertyDescriptor(holder, key);
      if (has) return { holder, isOwn: holder === first, has };
    }
    return undefined;
  };

  /**
   * Whether the value finds the property at the place; undefined where the run cannot tell: it does not know which of
   * its objects is the one of the analysis, or has no such member of the language.
   */
  const isAt = (place: Elsewhere, value: unknown, found: Looked | undefined, isStore: boolean): boolean | undefined => {
    if (place.in === "element") {
      if (place.at === "String") return typeof value === "string";
      return place.at.form === "typed" ? ArrayBuffer.isView(value) : Array.isArray(value);
    }
    if (place.in === "built-in") {
      const member = realm.builtIn(place.at);
      return member === undefined ? undefined : found !== undefined && (found.has.value ?? found.has.get) === member;
    }
    if (place.at === "absent") return !found;
    // Before the prototype has the property, a read finds nothing.
    if (place.in === "prototype" && (!found || found.isOwn)) return !found;
    const one = births.of(place.at);
    if (place.in === "accessor" && (!found || "value" in found.has)) return false;
    if (one === undefined) return undefined;
    // A store gives the one object its property, whatever is above it.
    return found?.holder === one || (place.in === "slot" && value === one && (isStore || !found));
  };

  /** Whether a value of the analysis is one of a library that the run does not have. */
  const isElsewhere = (value: Known): boolean =>
    objectsOf(value).some(({ origin: { at } }) => typeof at !== "string" && !realm.runs(at));

  /** The receiver of a member access and, where the key is computed, the key: `see` gets both. */
  const atMember = (node: Access, see: (receiver: unknown, key: string) => Seen): readonly Probe[] => {
    if (!realm.sees(node.expression)) return [];
    const spelled = spelledKey(node);
    if (spelled !== undefined) return [{ at: node.expression, see: (receiver) => see(receiver, spelled) }];
    const key = (node as ts.ElementAccessExpression).argumentExpression;
    if (!realm.sees(key)) return [];
    // Any other key than a text or a number becomes a name by code that would run a second time here.
    const withKey = (name: unknown, receiver: unknown): Seen =>
      typeof name === "string" || typeof name === "number" ? see(receiver, String(name)) : UNTOLD;
    return [{ at: key, first: node.expression, see: withKey }];
  };

  const ofAccess = (node: Access): readonly Probe[] => {
    const receiver = known.expression(node.expression);
    if (!answers.keysOf(node) || isElsewhere(receiver)) return [];
    const isStore = isStoreOnlyTarget(node);
    const spelt = ts.isElementAccessExpression(node) && spelledKey(node) === undefined ? known.keysOf(node) : undefined;
    const answerOf = new Map<string, AccessAnswer & { readonly claimed: Claimed; readonly elsewhere: Elsewhere[] }>();
    const answerAt = (key: string) => {
      const name = isIndexName(key) ? ANY_ELEMENT : key;
      if (!answerOf.has(name)) {
        const answer = answers.accessOf(receiver, name, !isStore);
        const layouts = answer.found.flatMap((place) => (place.in === "field" ? [place.at] : []));
        const elsewhere = answer.found.filter((place): place is Elsewhere => place.in !== "field");
        answerOf.set(name, { ...answer, claimed: { layouts, at: node }, elsewhere });
      }
      return answerOf.get(name)!;
    };
    return atMember(node, (value, key) => {
      if (!reaches(receiver)) return RUNS;
      if (spelt && !spelt.some((each) => canMeet(each, key)))
        return `has the key ${key}, which the analysis does not have`;
      const { found, unknown, mayBeNullish, claimed, elsewhere } = answerAt(key);
      if (isNullish(value)) return mayBeNullish ? UNTOLD : `is ${named(value)}`;
      // Only its class can look at a private name.
      if (unknown.length > 0 || key.startsWith("#")) return UNTOLD;
      const looked = lookedUp(value, key);
      const told = elsewhere.map((place) => isAt(place, value, looked, isStore));
      if (told.includes(true)) return HOLDS;
      const canBeElsewhere = told.includes(undefined);
      if (claimed.layouts.length > 0 && isInstance(value, claimed)) {
        if (!canBeElsewhere) instances.set(value, claimed);
        return HOLDS;
      }
      if (canBeElsewhere) return UNTOLD;
      return `is ${named(value)} with ${key} in none of: ${found.map((place) => place.in).join(", ") || "nothing"}`;
    });
  };

  const ofCall = (call: ts.CallExpression | ts.NewExpression, callee: ts.Expression): readonly Probe[] => {
    const value = known.expression(callee);
    const { functions, hasUnnamed, mayThrow } = answers.targetsOf(value, ts.isNewExpression(call));
    if (hasUnnamed && mayThrow) return [];
    const own = functions.filter((fn) => !fn.isBuiltIn).map(({ origin }) => origin.at as ts.Node);
    if (own.some((code) => !realm.runs(code) || !realm.original(code))) return [];
    const texts = new Set(own.map((code) => bare(realm.textOf(code))));
    const builtIns = functions.filter((fn) => fn.isBuiltIn).map((fn) => births.of(fn));
    const isTarget = (fn: Function): Seen => {
      if (hasUnnamed) return UNTOLD;
      const code = births.codeOf(fn);
      // No expression gives a method, so the run knows it by its text alone: two of one text are one to it.
      if (builtIns.includes(fn) || (code ? own.includes(code) : texts.has(bare(String(fn))))) return HOLDS;
      return builtIns.includes(undefined) ? UNTOLD : "runs another function";
    };
    const see = (fn: unknown): Seen => {
      if (!reaches(value)) return RUNS;
      if (typeof fn === "function") return isTarget(fn);
      return mayThrow ? UNTOLD : `is ${named(fn)}, no function`;
    };
    // `new` takes its constructor from any expression, and a call only from a name: a method needs its receiver.
    const isSeen = ts.isNewExpression(call)
      ? realm.original(callee) !== undefined
      : !isAccess(callee) && realm.sees(callee);
    if (isSeen) return [{ at: callee, see }];
    if (!isAccess(callee)) return [];
    return atMember(callee, (receiver, key) => {
      // The read of the method is the access's to answer for: where it throws, there is no call.
      const method = isNullish(receiver) ? undefined : lookedUp(receiver, key)?.has;
      if (isNullish(receiver) || (method && !("value" in method))) return UNTOLD;
      // What a getter gives is not known without running it a second time.
      return see(method?.value);
    });
  };

  const ofValue = (operand: ts.Expression): readonly Probe[] => {
    const value = known.expression(operand);
    const type = answers.typeOf(value);
    const isAnything = type.kind === "dynamic" && type.nullable === "both";
    if (!realm.sees(operand) || (isAnything && reaches(value))) return [];
    const claimed = type.kind === "instance" ? { layouts: type.layouts, at: operand } : undefined;
    const see = (real: unknown): Seen => {
      if (!reaches(value)) return RUNS;
      if (!fits(type, real)) return `is ${named(real)}, no ${type.kind}`;
      if (isNullish(real)) return HOLDS;
      if (type.kind === "dynamic") return UNTOLD;
      if (!claimed) return HOLDS;
      const difference = differsFromAll(claimed.layouts, real as object, false);
      if (!difference) instances.set(real as object, claimed);
      return difference ? `is no ${difference}` : HOLDS;
    };
    return [{ at: operand, see }];
  };

  const ofInstanceTest = (test: ts.BinaryExpression): readonly Probe[] => {
    const isNever = !reaches(known.expression(test.left), known.expression(test.right));
    const stated = answers.instanceTest(test);
    const always = stated?.others === "none" || (stated?.passing.length === 0 ? false : undefined);
    if (!realm.sees(test) || (always === undefined && !isNever)) return [];
    const see = (result: unknown): Seen => (isNever ? RUNS : result === always ? HOLDS : `is ${String(result)}`);
    return [{ at: test, see }];
  };

  const claims = answering<readonly Probe[]>({
    access: ({ access }) => ofAccess(access),
    call: ({ call, callee }) => ofCall(call, callee),
    instance: ({ test }) => ofInstanceTest(test),
    value: ({ operand }) => ofValue(operand),
  });

  return {
    // Of a value that the analysis does not know, the answers claim nothing.
    of: (question) => (askedOf(question).some((value) => known.expression(value).open) ? [] : claims(question)),
    wrongAtEnd: () =>
      [...instances].flatMap(([value, { layouts, at }]): Wrong[] => {
        const difference = differsFromAll(layouts, value, true);
        return difference ? [{ at, what: `got an object that is no ${difference} when the run is over` }] : [];
      }),
  };
}
