// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts about member accesses, held against the answers: which structs reach an access and what else
// does, which accessors it runs, which names its key can mean, where each struct has the property, and which stores a
// global answers. What the answers imply is asked at every access of the code, so a statement that the facts lack shows.
import { isNullish, type Known, objectsOf, only } from "../../../src/ir/analysis/object-flow/known.ts";
import { type AbstractObject, canNameSlot } from "../../../src/ir/analysis/object-flow/objects.ts";
import { ownDefinitions } from "../../../src/ir/analysis/object-flow/own-definitions.ts";
import { partKey, takenApart } from "../../../src/ir/analysis/object-flow/pattern-parts.ts";
import { type Access, isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import { fieldKey } from "../../../src/ir/classes/sealed-callables.ts";
import type { SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type { Running, SealedAccess, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { Places } from "../../../src/ir/classes/sealed-places.ts";
import { isStoreOnlyTarget, isStoreTarget } from "../../../src/shared/binding-writes.ts";
import { lazily } from "../../../src/shared/lazily.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Found } from "./answers.mts";
import { bothWays, differing } from "./both-ways.mts";
import { FIELDS } from "./stated-facts.mts";
import { type Comparison, sameFields } from "./todays-structs.mts";

/** Where the facts have a property of a struct: `lookup` where they say nothing, and code looks it up when it runs. */
type Place = "field" | "accessor" | "kept" | "lookup";

const placeIn = ({ layout, accessors, kept }: SealedConstructor, key: string): Place => {
  if (layout.fields.some(({ name }) => name === key)) return "field";
  if (accessors.has(key)) return "accessor";
  return kept.has(key) ? "kept" : "lookup";
};

/**
 * The same place in the words of the facts, which keep the value that every instance finds above itself for good.
 * Undefined for the two places that the facts do not know: the property that one object above holds for a while, and
 * the property of the instance itself that is no field.
 */
function inFacts(place: Found | undefined): Place | undefined {
  if (!place) return "lookup";
  if (place.in === "prototype" || place.in === "built-in") return "kept";
  return place.in === "field" || place.in === "accessor" ? place.in : undefined;
}

const NONE_RUNS: Running = new Map();

export interface AccessComparison {
  /** The accesses of some code, the names of their keys and what a call defines, both ways. */
  ofAccesses(view: SealedView, places: Places): void;
  /** Each read that a global answers, with its stores. */
  ofKeptReads(view: SealedView): void;
  /** The statement of the facts at an access that `receiver` reaches under the key, as the answers imply it. */
  reached(receiver: Known, key: string, isRead: boolean, isStored: boolean): SealedAccess | undefined;
}

/** `program`: the accesses of all the code, among which the stores of a kept property are. */
export function accessComparison(
  { known, answers, structs, differs, saysMore }: Comparison,
  program: Pick<Places, "accesses">,
): AccessComparison {
  const { flow } = known;
  const structsIn = (value: Known): AbstractObject[] => objectsOf(value).filter((object) => structs.structOf(object));
  const makersIn = (value: Known): SealedConstructor[] => structsIn(value).map((each) => structs.structOf(each)!);

  /** The accessors that the instances run, by their structs: each where the answers place the property in one. */
  const running = (instances: readonly AbstractObject[], key: string, accessor: "get" | "set", isRead: boolean) =>
    new Map(
      instances.flatMap((instance) => {
        const [place, ...others] = answers.accessOf(only(instance), key, isRead).found;
        const fn =
          others.length === 0 && place?.in === "accessor" ? place.at.onlyAccessors(key)?.[accessor] : undefined;
        const callable = fn && structs.callableOf(fn);
        return callable ? [[structs.structOf(instance)!, callable] as const] : [];
      }),
    );

  const reached: AccessComparison["reached"] = (receiver, key, isRead, isStored) => {
    const instances = structsIn(receiver);
    if (instances.length === 0) return undefined;
    const present = [...receiver.types].filter((type) => !isNullish(type));
    return {
      key,
      receivers: instances.map((instance) => structs.structOf(instance)!),
      hasOtherReceivers: receiver.open !== undefined || present.length > instances.length,
      mayBeNullish: answers.accessOf(receiver, key, isRead).mayBeNullish,
      getters: isRead ? running(instances, key, "get", isRead) : NONE_RUNS,
      setters: isStored ? running(instances, key, "set", isRead) : NONE_RUNS,
    };
  };

  /** The store of a first value finds the slot in every struct that gets it, whatever else the flow has there. */
  const firstStore = (key: string, self: Known): SealedAccess | undefined => {
    const receivers = makersIn(self);
    if (receivers.length === 0) return undefined;
    return { key, receivers, hasOtherReceivers: false, mayBeNullish: false, getters: NONE_RUNS, setters: NONE_RUNS };
  };

  const definedBy = (call: ts.CallExpression) => {
    const own = ownDefinitions(call, flow);
    const self = own && known.expression(own.self);
    const receivers = self ? makersIn(self) : [];
    if (!own || !self || receivers.length === 0) return undefined;
    return {
      ...own,
      self,
      receivers,
      hasOtherReceivers: self.open !== undefined || receivers.length < self.types.size,
    };
  };

  /** `defined`: the values that the calls of the code define, each with its name and the object that gets it. */
  const accessAt =
    (defined: ReadonlyMap<ts.Node, readonly [string, Known]>) =>
    (node: ts.Node): SealedAccess | undefined => {
      const value = defined.get(node);
      if (value) return firstStore(...value);
      if (isAccess(node)) {
        const key = spelledKey(node);
        const receiver = known.expression(node.expression);
        return key === undefined ? undefined : reached(receiver, key, !isStoreOnlyTarget(node), isStoreTarget(node));
      }
      if (ts.isBindingElement(node)) {
        const key = partKey(node);
        const whole = key === undefined ? undefined : takenApart(node.parent, known);
        return whole && reached(whole, key!, true, false);
      }
      const key = ts.isPropertyDeclaration(node) ? fieldKey(node.name) : undefined;
      return key === undefined ? undefined : firstStore(key, flow.functions.activation(node.parent).self);
    };

  /** The names of a key that the file tells without spelling one, where each can be that of a slot. */
  const chosenNames = (node: Access): readonly string[] | undefined => {
    const names = spelledKey(node) === undefined ? answers.keysOf(node) : undefined;
    return names && names.length > 0 && names.every(canNameSlot) ? names : undefined;
  };
  const choicesAt = (node: Access): ReadonlyMap<string, SealedAccess> | undefined => {
    const receiver = known.expression(node.expression);
    const names = structsIn(receiver).length > 0 ? chosenNames(node) : undefined;
    const use = [!isStoreOnlyTarget(node), isStoreTarget(node)] as const;
    return names && new Map(names.map((name) => [name, reached(receiver, name, ...use)!]));
  };
  /** The instances that reach an access whose key can mean names that the file does not tell. */
  const indexedAt = (node: Access): readonly AbstractObject[] | undefined => {
    const instances = structsIn(known.expression(node.expression));
    const isIndexed = ts.isElementAccessExpression(node) && spelledKey(node) === undefined && !chosenNames(node);
    return isIndexed && instances.length > 0 ? instances : undefined;
  };

  /** Where the instances of one struct find the property, as the facts have it and as the answers do. */
  const ofPlace = (node: ts.Node, key: string, maker: SealedConstructor, isRead: boolean): void => {
    const instance = structs.instanceOf(maker);
    if (!instance) return;
    const today = placeIn(maker, key);
    const { found, unknown, canRunCode } = answers.accessOf(only(instance), key, isRead);
    const [place, ...others] = found;
    const said = others.length > 0 ? undefined : inFacts(place);
    const property = `${key} of ${maker.layout.name}`;
    // A member of the language is kept or looked up, as the first access of the facts found it.
    const isMore = today === "lookup" && others.length === 0 && (said === undefined || place?.in === "built-in");
    if (isMore) saysMore(node, `${property} is in a ${place!.in}`);
    else if (said !== today) differs(node, `${property} is in ${today}, and by the answers ${said}`);
    if (place?.in === "field" && !sameFields(place.at, maker.layout))
      differs(node, `${key} is a field of ${place.at.name}, which is another layout than the struct's`);
    // Where the facts have the place, it says whether the access runs code, and no value is without one.
    if (today !== "lookup" && canRunCode !== (today === "accessor"))
      differs(
        node,
        `${property} is in ${today}, and by the answers the access ${canRunCode ? "can run" : "runs no"} code`,
      );
    if (today !== "lookup" && unknown.length > 0)
      differs(node, `${property} is in ${today}, and the answers do not know where: ${unknown.join(", ")}`);
  };
  const sameAccess = (stated: SealedAccess, implied: SealedAccess, node: ts.Node): string[] => {
    const isRead = isAccess(node) ? !isStoreOnlyTarget(node) : ts.isBindingElement(node);
    for (const maker of stated.receivers) ofPlace(node, stated.key, maker, isRead);
    return differing(FIELDS.accesses, stated, implied);
  };
  const underNames = (
    stated: ReadonlyMap<string, SealedAccess>,
    implied: ReadonlyMap<string, SealedAccess>,
    node: ts.Node,
  ): string[] => [
    ...[...implied.keys()].filter((name) => !stated.has(name)).map((name) => `the key can mean ${name} by the answers`),
    ...[...stated].flatMap(([name, access]) => {
      const meant = implied.get(name);
      if (!meant) return [`the key can mean ${name} in the facts, and not by the answers`];
      return sameAccess(access, meant, node).map((difference) => `under ${name}: ${difference}`);
    }),
  ];

  /** The one place that the answers give the access under a key that it spells. */
  const onePlace = (access: Access, isRead: boolean): Found | undefined => {
    const key = spelledKey(access);
    const receiver = known.expression(access.expression);
    const [place, ...others] = key === undefined ? [] : answers.accessOf(receiver, key, isRead).found;
    return others.length === 0 ? place : undefined;
  };
  /** The accesses of the program that store, by the place that the answers give each, and under it by their key. */
  const stores = lazily(() =>
    flow.contexts.within(undefined, () => {
      const byPlace = new Map<unknown, Map<string, Access[]>>();
      for (const access of program.accesses.filter(isStoreTarget)) {
        const place = onePlace(access, !isStoreOnlyTarget(access));
        if (!place) continue;
        const key = spelledKey(access)!;
        const byKey = byPlace.get(place.at) ?? new Map<string, Access[]>();
        byPlace.set(place.at, byKey.set(key, [...(byKey.get(key) ?? []), access]));
      }
      return byPlace;
    }),
  );

  return {
    reached,
    ofAccesses(view, { accesses, parts, fields, calls }) {
      bothWays(differs, "definitions", calls, view.definitions, definedBy, (stated, implied) =>
        differing(FIELDS.definitions, stated, implied),
      );
      const defined = new Map(
        calls.flatMap((call) => {
          const { each = [], self } = definedBy(call) ?? {};
          return each.map(({ name, value }) => [value as ts.Node, [name, self!] as const] as const);
        }),
      );
      const nodes = [...accesses, ...parts, ...fields, ...defined.keys()];
      bothWays(differs, "accesses", nodes, view.accesses, accessAt(defined), sameAccess);
      bothWays(differs, "choices", accesses, view.choices, choicesAt, underNames);
      // Under each name, the facts state the access of the instances alone.
      bothWays(differs, "indexed", accesses, view.indexed, indexedAt, ({ named }, instances, node) =>
        named.flatMap((access) => sameAccess(access, reached(only(...instances), access.key, true, false)!, node)),
      );
    },
    // A global holds the property of one object: the answers have to give the read one place in an object, and that
    // place to no other store than those of the facts.
    ofKeptReads({ keptReads }) {
      for (const [node, kept] of keptReads) {
        const place = onePlace(node as Access, true);
        const isOwn = place?.in === "slot" || place?.in === "field";
        const implied = {
          key: spelledKey(node as Access),
          stores: (isOwn && stores().get(place.at)?.get(kept.key)) || [],
        };
        for (const difference of differing(FIELDS.keptReads, kept, implied)) differs(node, `keptReads: ${difference}`);
      }
    },
  };
}
