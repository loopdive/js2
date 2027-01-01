// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts about member accesses, held against the answers: where the instances of a struct find a
// property, which values get to the access, and which property a global answers.
import { isNullish, type Known, objectsOf, only } from "../../../src/ir/analysis/object-flow/known.ts";
import { oneObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { takenApart } from "../../../src/ir/analysis/object-flow/pattern-parts.ts";
import { type Access, isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import type { KeptProperty } from "../../../src/ir/classes/kept-properties.ts";
import type { SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type { SealedAccess } from "../../../src/ir/classes/sealed-facts.ts";
import { isStoreOnlyTarget } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Found } from "./answers.mts";
import { type Comparison, isCallable, sameFields } from "./todays-structs.mts";

/** Where the facts have a property of a struct: `lookup` where they say nothing, and code looks it up when it runs. */
type Place = "field" | "accessor" | "kept" | "lookup";

const placeIn = ({ layout, accessors, kept }: SealedConstructor, key: string): Place => {
  if (layout.fields.some(({ name }) => name === key)) return "field";
  if (accessors.has(key)) return "accessor";
  return kept.has(key) ? "kept" : "lookup";
};

/** The facts keep the value that every instance finds above itself; the answers name the object that has it for good. */
const asFacts = ({ in: where }: Found): Found["in"] | Place =>
  where === "prototype" || where === "built-in" ? "kept" : where;

export interface AccessComparison {
  /** `node`: a member access, or a part of a pattern, which the facts state an access at too. */
  ofAccess(node: ts.Node, access: SealedAccess): void;
  /** Under one name of a key that can be any: the facts state it of the instances alone, whatever else gets there. */
  ofIndexed(node: ts.Node, access: SealedAccess): void;
  ofKeptRead(node: ts.Node, kept: KeptProperty): void;
  /**
   * How many accesses were stated at a node with no receiver that the flow can be asked for (neither a member access
   * nor a part of a pattern): there, only where each struct has the property is compared, and not which values get there.
   */
  withoutReceiver(): number;
}

export function accessComparison({ known, answers, structs, differs, saysMore }: Comparison): AccessComparison {
  let withoutReceiver = 0;

  /** Where the instances of one struct find the property, as the facts have it and as the answers do. */
  const ofReceiver = (node: ts.Node, access: SealedAccess, maker: SealedConstructor, isRead: boolean): void => {
    const instance = structs.instanceOf(maker);
    if (!instance) return;
    const today = placeIn(maker, access.key);
    const [place, ...others] = answers.accessOf(only(instance), access.key, isRead).found;
    const said = place ? asFacts(place) : "lookup";
    if (others.length > 0 || (today !== "lookup" && said !== today))
      differs(node, `${access.key} is in ${today}, not ${said}`);
    else if (said !== today) saysMore(node, `${access.key} is in ${said}`);
    if (place?.in === "field" && !sameFields(place.at, maker.layout))
      differs(node, `${access.key} is a field of ${place.at.name}, which is another layout than the struct's`);
    if (place?.in !== "accessor") return;
    const { get, set } = place.at.onlyAccessors(access.key) ?? {};
    const run = [access.getters.get(maker), access.setters.get(maker)].flatMap((callable) => callable ?? []);
    if (!run.every((callable) => [get, set].some((fn) => fn && isCallable(fn, callable))))
      differs(node, `${access.key} runs another accessor`);
  };

  const receiverOf = (node: ts.Node): Known | undefined => {
    if (isAccess(node)) return known.expression(node.expression);
    return ts.isBindingElement(node) ? takenApart(node.parent, known) : undefined;
  };

  /** Which values get to the access, as the facts have it and as the flow does. */
  const ofReceivers = (node: ts.Node, access: SealedAccess, receiver: Known, isRead: boolean): void => {
    const present = [...receiver.types].filter((type) => !isNullish(type));
    const makers = objectsOf(receiver).flatMap((object) => structs.structOf(object) ?? []);
    if (makers.length !== access.receivers.length || !makers.every((maker) => access.receivers.includes(maker)))
      differs(node, "the flow has other structs get there than the facts");
    if (access.hasOtherReceivers !== (receiver.open !== undefined || present.length > makers.length))
      differs(node, "the flow and the facts do not agree on whether other values get there");
    if (access.mayBeNullish !== answers.accessOf(receiver, access.key, isRead).mayBeNullish)
      differs(node, "the answer and the facts do not agree on whether null or undefined gets there");
  };

  /** `reaching`: the values that the facts speak of, among all that get to the access. */
  const compared =
    (reaching: (receiver: Known) => Known) =>
    (node: ts.Node, access: SealedAccess): void => {
      const isRead = isAccess(node) ? !isStoreOnlyTarget(node) : ts.isBindingElement(node);
      for (const maker of access.receivers) ofReceiver(node, access, maker, isRead);
      const receiver = receiverOf(node);
      if (receiver) ofReceivers(node, access, reaching(receiver), isRead);
      else withoutReceiver++;
    };
  const structsAmong = (receiver: Known): Known =>
    only(...objectsOf(receiver).filter((object) => structs.structOf(object)));

  return {
    ofAccess: compared((receiver) => receiver),
    ofIndexed: compared(structsAmong),
    // A global holds the property of one object: the answers have to name the place in that object, and no other.
    ofKeptRead(node, { key }) {
      const receiver = known.expression((node as Access).expression);
      const object = oneObject(receiver);
      const form = object && answers.layoutOf(object);
      const { found } = answers.accessOf(receiver, key, true);
      const isOwn = ({ in: where, at }: Found): boolean =>
        where === "slot" ? at === object : where === "field" && form?.form === "fields" && at === form.layout;
      if (found.length !== 1 || !isOwn(found[0]!))
        differs(node, `${key} is kept in a global, and the answer is in: ${found.map((each) => each.in).join(", ")}`);
    },
    withoutReceiver: () => withoutReceiver,
  };
}
