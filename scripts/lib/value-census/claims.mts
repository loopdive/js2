// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a run of the program: for each question of an operation, the values to look at,
// and what has to hold of them. A claim that does not hold would become a wrong result in code that relies on it.
import { differsFrom, fits } from "../../../tests/helpers/type-claims.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { type Known, objectsOf } from "../../../src/ir/analysis/object-flow/known.ts";
import { canMeet, isIndexName } from "../../../src/ir/analysis/object-flow/objects.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import { type Access, isAccess } from "../../../src/ir/classes/sealed-places.ts";
import { isStoreOnlyTarget } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import { type AccessAnswer, ANY_ELEMENT, type Answers, type Found } from "./answers.mts";
import type { Births } from "./births.mts";
import { type Probe, type Realm, SEE } from "./probes.mts";
import type { Question } from "./questions.mts";

const RUNS = "runs, and the analysis has no value that gets there";
const unreached = ({ types }: Known): string | undefined => (types.size === 0 ? RUNS : undefined);
const named = (value: unknown): string => (Array.isArray(value) ? "an array" : value === null ? "null" : typeof value);

/** The text of a function without what the run puts in, and without what the language leaves out of a method. */
const bare = (text: string): string =>
  text
    .replace(/^static\s+/, "")
    .replace(new RegExp(`;?${SEE}\\(\\d+,[\\w$]+\\);`, "g"), "")
    .replace(new RegExp(`${SEE}\\(\\d+,`, "g"), "")
    .replace(/[()\s]/g, "");

interface Looked {
  readonly holder: object;
  readonly isOwn: boolean;
  readonly has: PropertyDescriptor;
}

export function claimsOf(
  known: KnownTypes,
  answers: Answers,
  births: Births,
  realm: Realm,
): (question: Question) => readonly Probe[] {
  /** The object in which a lookup of `key` ends, and what it has there. */
  const lookedUp = (value: unknown, key: string): Looked | undefined => {
    const first = realm.toObject(value);
    for (let holder: object | null = first; holder; holder = Object.getPrototypeOf(holder)) {
      const has = Object.getOwnPropertyDescriptor(holder, key);
      if (has) return { holder, isOwn: holder === first, has };
    }
    return undefined;
  };

  const isAt = (place: Found, value: unknown, found: Looked | undefined): boolean => {
    if (place.in === "field")
      return typeof value === "object" && differsFrom(place.at, value as object, false) === undefined;
    if (place.in === "element")
      return place.at === "String" ? typeof value === "string" : Array.isArray(value) || ArrayBuffer.isView(value);
    if (place.in === "built-in") {
      const own = realm.builtIn(place.at);
      return own === undefined || (found !== undefined && (found.has.value ?? found.has.get) === own);
    }
    // An object that the run cannot tell from others is taken for the one of the analysis.
    const one = place.at === "absent" ? undefined : births.of(place.at);
    const isHolder = one === undefined || one === found?.holder;
    if (place.in === "accessor") return found !== undefined && !("value" in found.has) && isHolder;
    if (place.in === "slot") return isHolder || one === value;
    if (found?.isOwn) return false;
    return place.at === "absent" ? !found : !found || isHolder;
  };

  /** Whether a value of the analysis is one of a library that the run does not have. */
  const isElsewhere = (value: Known): boolean =>
    objectsOf(value).some(({ origin: { at } }) => typeof at !== "string" && !realm.runs(at));

  /** The receiver of a member access and, where the key is computed, the key: `see` gets both. */
  const atMember = (node: Access, see: (receiver: unknown, key: string) => string | undefined): readonly Probe[] => {
    if (!realm.sees(node.expression)) return [];
    const spelled = spelledKey(node);
    if (spelled !== undefined) return [{ at: node.expression, see: (receiver) => see(receiver, spelled) }];
    const key = (node as ts.ElementAccessExpression).argumentExpression;
    if (!realm.sees(key)) return [];
    const receivers: unknown[] = [];
    // Any other key than a text or a number becomes a name by code that would run a second time here.
    const withKey = (name: unknown): string | undefined => {
      const receiver = receivers.pop();
      return typeof name === "string" || typeof name === "number" ? see(receiver, String(name)) : undefined;
    };
    return [
      { at: node.expression, see: (receiver) => void receivers.push(receiver) },
      { at: key, see: withKey },
    ];
  };

  const ofAccess = (node: Access): readonly Probe[] => {
    const receiver = known.expression(node.expression);
    if (receiver.open || !answers.keysOf(node) || isElsewhere(receiver)) return [];
    const spelt = ts.isElementAccessExpression(node) && spelledKey(node) === undefined ? known.keysOf(node) : undefined;
    const placesOf = new Map<string, AccessAnswer>();
    const placesAt = (key: string): AccessAnswer => {
      const name = isIndexName(key) ? ANY_ELEMENT : key;
      if (!placesOf.has(name)) placesOf.set(name, answers.accessOf(receiver, name, !isStoreOnlyTarget(node)));
      return placesOf.get(name)!;
    };
    return atMember(node, (value, key) => {
      if (receiver.types.size === 0) return RUNS;
      if (spelt && !spelt.some((each) => canMeet(each, key)))
        return `has the key ${key}, which the analysis does not have`;
      const { found, unknown, mayBeNullish } = placesAt(key);
      if (value === undefined || value === null) return mayBeNullish ? undefined : `is ${named(value)}`;
      if (unknown.length > 0 || key.startsWith("#")) return undefined;
      const looked = lookedUp(value, key);
      if (found.some((place) => isAt(place, value, looked))) return undefined;
      return `is ${named(value)} with ${key} in none of: ${found.map((place) => place.in).join(", ") || "nothing"}`;
    });
  };

  const ofCall = (call: ts.CallExpression | ts.NewExpression, callee: ts.Expression): readonly Probe[] => {
    const value = known.expression(callee);
    if (value.open) return [];
    const { functions, hasUnnamed, mayThrow } = answers.targetsOf(value, ts.isNewExpression(call));
    const codes = functions.map(({ origin }) => origin.at);
    const nodes = codes.filter((code) => typeof code !== "string");
    if (nodes.some((target) => !realm.runs(target) || !realm.original(target))) return [];
    const texts = new Set(nodes.map((target) => bare(realm.textOf(target))));
    const builtIns = codes.flatMap((code) => (typeof code === "string" ? [realm.builtIn(code)] : []));
    const isTarget = (fn: Function): boolean =>
      hasUnnamed || builtIns.includes(undefined) || builtIns.includes(fn) || texts.has(bare(String(fn)));
    const see = (fn: unknown): string | undefined => {
      if (typeof fn !== "function") return unreached(value) ?? (mayThrow ? undefined : `is ${named(fn)}, no function`);
      return isTarget(fn) ? undefined : (unreached(value) ?? "runs another function");
    };
    // `new` takes its constructor from any expression, and a call only from a name: a method needs its receiver.
    const isSeen = ts.isNewExpression(call)
      ? realm.original(callee) !== undefined
      : !isAccess(callee) && realm.sees(callee);
    if (isSeen) return [{ at: callee, see }];
    if (!isAccess(callee)) return [];
    return atMember(callee, (receiver, key) => {
      const method = receiver === undefined || receiver === null ? undefined : lookedUp(receiver, key)?.has;
      // What a getter gives is not known without running it a second time.
      return method && !("value" in method) ? undefined : see(method?.value);
    });
  };

  const ofValue = (operand: ts.Expression): readonly Probe[] => {
    const value = known.expression(operand);
    if (value.open || !realm.sees(operand)) return [];
    const type = answers.typeOf(value);
    const see = (real: unknown) =>
      unreached(value) ?? (fits(type, real) ? undefined : `is ${named(real)}, no ${type.kind}`);
    return [{ at: operand, see }];
  };

  const ofInstanceTest = (test: ts.BinaryExpression): readonly Probe[] => {
    const sides = [test.left, test.right].map((side) => known.expression(side));
    if (sides.some((side) => side.open) || !realm.sees(test)) return [];
    const stated = answers.instanceTest(test);
    const always = stated?.others === "none" || (stated?.passing.length === 0 ? false : undefined);
    const none = sides.some((side) => side.types.size === 0) ? RUNS : undefined;
    const see = (result: unknown) =>
      none ?? (always === undefined || result === always ? undefined : `is ${String(result)}`);
    return [{ at: test, see }];
  };

  return (question) => {
    if (question.ask === "access") return ofAccess(question.access);
    if (question.ask === "call") return ofCall(question.call, question.callee);
    return question.ask === "instance" ? ofInstanceTest(question.test) : ofValue(question.operand);
  };
}
