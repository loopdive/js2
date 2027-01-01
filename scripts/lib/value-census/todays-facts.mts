// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Whether the facts that the compiler lowers with today follow from the answers under today's decision. The
// facts speak only of the objects that they hold as structs. Of those, the flow and the answers that are asked with it
// must say the same at every access, call and `new` that the facts state: then `sealed-facts.ts` can ask the answers
// and lead to the same code. The facts and the answers read one flow, in part with the same helpers: that they agree
// says nothing of whether they are right, which only the run of a program shows (`run-check.mts`).
import type { Context } from "../../../src/ir/analysis/object-flow/contexts.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { isNullish, type Known, objectsOf, only } from "../../../src/ir/analysis/object-flow/known.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { takenApart } from "../../../src/ir/analysis/object-flow/pattern-parts.ts";
import type { SealedLayout } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { codeOf, type SealedCallable } from "../../../src/ir/classes/sealed-callables.ts";
import type { SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type {
  SealedAccess,
  SealedConstruction,
  SealedFacts,
  SealedView,
} from "../../../src/ir/classes/sealed-facts.ts";
import type { SealedCall } from "../../../src/ir/classes/sealed-invocations.ts";
import { isStoreOnlyTarget } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Answers, Found } from "./answers.mts";
import { placeOf } from "./places.mts";
import { calleeOf } from "./questions.mts";

export interface FactsCheck {
  /**
   * The accesses, calls and `new` that the facts state something of, over all the code that they describe. Without
   * `super(…)`: what that runs is no question to the answers, since the class names its parent.
   */
  readonly stated: number;
  /**
   * Of those, the accesses at a node with no receiver that the flow can be asked for (neither a member access nor a
   * part of a pattern): there, only where each struct has the property is compared, and not which values get there.
   */
  readonly withoutReceiver: number;
  /** Where the facts say of a struct what the flow, or an answer that is asked with it, does not say. */
  readonly different: readonly string[];
  /** Where the answers say more of a struct than the facts do. */
  readonly more: readonly string[];
}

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

const sameFields = (one: SealedLayout, other: SealedLayout): boolean =>
  one.declaration === other.declaration &&
  one.fields.length === other.fields.length &&
  one.fields.every(({ name, type }, at) => {
    const { name: otherName, type: otherType } = other.fields[at]!;
    return name === otherName && type.kind === otherType.kind && type.nullable === otherType.nullable;
  });

/** Whether the function object is the one whose code the facts call directly. */
const isCallable = ({ origin: { at, context } }: AbstractObject, callable: SealedCallable): boolean =>
  typeof at !== "string" && codeOf(at) === callable.fn && (!callable.context || callable.context === context);

export function todaysFacts(known: KnownTypes, facts: SealedFacts, answers: Answers): FactsCheck {
  const { flow } = known;
  const different: string[] = [];
  const more: string[] = [];
  let stated = 0;
  let withoutReceiver = 0;
  const differs = (node: ts.Node, what: string): void => void different.push(`${placeOf(node)}: ${what}`);

  /**
   * The object of the analysis that stands for the instances of each struct. The facts do not name it, and their
   * layouts are not those of the answers: it is the one object with the same fields from the same declaration.
   */
  const instanceOf = new Map<SealedConstructor, AbstractObject>();
  const structOf = new Map<AbstractObject, SealedConstructor>();
  for (const object of flow.objects()) {
    const form = answers.layoutOf(object);
    const { context } = (flow.madeWith(object, "function") ?? object).origin;
    const maker =
      form?.form === "fields" &&
      facts.constructors.find((each) => each.context === context && sameFields(each.layout, form.layout));
    if (!maker) continue;
    if (instanceOf.has(maker)) differs(maker.layout.declaration, `two objects have the fields of ${maker.layout.name}`);
    instanceOf.set(maker, object);
    structOf.set(object, maker);
  }
  for (const maker of facts.constructors)
    if (!instanceOf.has(maker))
      differs(maker.layout.declaration, `no object has the fields of the struct ${maker.layout.name}`);

  const receiverOf = (node: ts.Node): Known | undefined => {
    if (isAccess(node)) return known.expression(node.expression);
    return ts.isBindingElement(node) ? takenApart(node.parent, known) : undefined;
  };

  /** Where the instances of one struct find the property, as the facts have it and as the answers do. */
  const ofReceiver = (node: ts.Node, access: SealedAccess, maker: SealedConstructor, isRead: boolean): void => {
    const instance = instanceOf.get(maker);
    if (!instance) return;
    const today = placeIn(maker, access.key);
    const [place, ...others] = answers.accessOf(only(instance), access.key, isRead).found;
    const said = place ? asFacts(place) : "lookup";
    if (others.length > 0 || (today !== "lookup" && said !== today))
      differs(node, `${access.key} is in ${today}, not ${said}`);
    else if (said !== today) more.push(`${placeOf(node)}: ${access.key} is in ${said}`);
    if (place?.in !== "accessor") return;
    const { get, set } = place.at.onlyAccessors(access.key) ?? {};
    const run = [access.getters.get(maker), access.setters.get(maker)].flatMap((callable) => callable ?? []);
    if (!run.every((callable) => [get, set].some((fn) => fn && isCallable(fn, callable))))
      differs(node, `${access.key} runs another accessor`);
  };

  const ofAccess = (node: ts.Node, access: SealedAccess): void => {
    const isRead = isAccess(node) ? !isStoreOnlyTarget(node) : ts.isBindingElement(node);
    for (const maker of access.receivers) ofReceiver(node, access, maker, isRead);
    const receiver = receiverOf(node);
    if (!receiver) {
      withoutReceiver++;
      return;
    }
    const present = [...receiver.types].filter((type) => !isNullish(type));
    const structs = objectsOf(receiver).flatMap((object) => structOf.get(object) ?? []);
    if (structs.length !== access.receivers.length || !structs.every((maker) => access.receivers.includes(maker)))
      differs(node, "the flow has other structs get there than the facts");
    if (access.hasOtherReceivers !== (receiver.open !== undefined || present.length > structs.length))
      differs(node, "the flow and the facts do not agree on whether other values get there");
    if (access.mayBeNullish !== answers.accessOf(receiver, access.key, isRead).mayBeNullish)
      differs(node, "the answer and the facts do not agree on whether null or undefined gets there");
  };

  const ofCall = (node: ts.CallExpression, call: SealedCall, { accesses }: SealedView): void => {
    const { functions, hasUnnamed, mayThrow } = answers.targetsOf(known.expression(calleeOf(node, known)), false);
    const targets = call.targets.map(({ callable }) => callable);
    if (!targets.every((callable) => functions.some((fn) => isCallable(fn, callable))))
      differs(node, "the facts call a function that the answers do not name");
    // What other values run is beside the point.
    if (call.access && accesses.get(call.access)?.hasOtherReceivers) return;
    if (hasUnnamed || !functions.every((fn) => targets.some((callable) => isCallable(fn, callable))))
      differs(node, "the answers name a function that the facts do not call");
    const canLack = call.lacksMethod !== "never" || call.place !== undefined;
    if (mayThrow && !canLack) differs(node, "the callee can be no function");
    if (canLack && !mayThrow) more.push(`${placeOf(node)}: the callee is always a function`);
  };

  const ofConstruction = (node: ts.NewExpression, { maker, callable }: SealedConstruction): void => {
    const [instance] = objectsOf(known.expression(node));
    if (!instance || structOf.get(instance) !== maker) differs(node, "makes no instance of the struct");
    const { functions, hasUnnamed, mayThrow } = answers.targetsOf(known.expression(node.expression), true);
    const [fn, ...others] = functions;
    if (hasUnnamed || others.length > 0 || fn?.origin.at !== maker.layout.declaration)
      differs(node, "runs another constructor");
    else if (callable && (mayThrow || !isCallable(fn, callable))) differs(node, "has no direct call");
  };

  const ofView = (view: SealedView, context: Context | undefined): void =>
    flow.contexts.within(context, () => {
      const choices = [...view.choices].flatMap(([node, each]) =>
        [...each.values()].map((access) => [node, access] as const),
      );
      const calls = [...view.calls].filter(([{ expression }]) => expression.kind !== ts.SyntaxKind.SuperKeyword);
      for (const [node, access] of [...view.accesses, ...choices]) ofAccess(node, access);
      for (const [node, call] of calls) ofCall(node, call, view);
      for (const [node, construction] of view.constructions) ofConstruction(node as ts.NewExpression, construction);
      stated += view.accesses.size + choices.length + calls.length + view.constructions.size;
    });
  ofView(facts, undefined);
  // A body without a context has the facts of the whole program.
  for (const [{ context }, view] of facts.bodies) if (context) ofView(view, context);
  return { stated, withoutReceiver, different, more };
}
