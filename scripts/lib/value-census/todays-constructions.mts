// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts about the places that make objects and that test what made one, held against the answers:
// which struct a `new` or an object literal makes, which body a `new` runs directly, and which structs pass an
// `instanceof`. Asked at every such node of the code, so a statement that the facts lack shows.
import { objectsOf } from "../../../src/ir/analysis/object-flow/known.ts";
import { type AbstractObject, oneObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { steadyObject } from "../../../src/ir/analysis/object-flow/steady.ts";
import type { SealedCallable } from "../../../src/ir/classes/sealed-callables.ts";
import { hasGenericCall, isOnly, type SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type { SealedConstruction, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { SealedInstanceTest } from "../../../src/ir/classes/sealed-instance-tests.ts";
import type { Places } from "../../../src/ir/classes/sealed-places.ts";
import { ts } from "../../../src/ts-api.ts";
import { bothWays, differing } from "./both-ways.mts";
import { FIELDS } from "./stated-facts.mts";
import type { Comparison } from "./todays-structs.mts";

type Made = Pick<Places, "constructions" | "literals" | "instanceTests">;

export const constructionComparison =
  ({ known, answers, structs, differs }: Comparison) =>
  (view: SealedView, { constructions, literals, instanceTests }: Made): void => {
    const { flow } = known;

    /** The object that a `new` always makes with the one function that the answers name, and the body that it runs directly. */
    const madeAt = (node: ts.NewExpression) => {
      const callee = known.expression(node.expression);
      const [fn, ...others] = answers.targetsOf(callee, true).functions;
      const made = known.expression(node);
      const isOfIt = (object: AbstractObject): boolean => flow.madeWith(object, "function") === fn;
      const instance = fn && others.length === 0 ? objectsOf(made).find(isOfIt) : undefined;
      if (!instance || !isOnly(made, instance) || !isOnly(callee, fn)) return undefined;
      // The callee is one function, never undefined or null, and no argument is spread.
      const runsDirectly = !node.arguments?.some(ts.isSpreadElement) && callee.types.size === 1;
      if (!hasGenericCall(instance) && !runsDirectly) return undefined;
      return { instance, fn: fn!, callable: runsDirectly ? structs.callableOf(fn!) : undefined };
    };
    const constructionAt = (node: ts.NewExpression): Pick<SealedConstruction, "maker" | "callable"> | undefined => {
      const made = madeAt(node);
      const maker = made && structs.structOf(made.instance);
      return maker && { maker, callable: made.callable };
    };
    /** The body that a `new` runs on an ordinary object: that of a function with its own prototype, found for good. */
    const generalAt = (node: ts.NewExpression): SealedCallable | undefined => {
      const { instance, fn, callable } = madeAt(node) ?? {};
      if (!instance || !callable || callable.result || structs.structOf(instance)) return undefined;
      const hasOwnPrototype = oneObject(instance.prototypes) === flow.madeWith(fn!, "prototype");
      const isOne = hasGenericCall(instance) && hasOwnPrototype && fn!.origin.isOnlyOne();
      return isOne && steadyObject(node.expression, known) === fn ? callable : undefined;
    };
    const literalAt = (node: ts.ObjectLiteralExpression): SealedConstructor | undefined => {
      const made = known.expression(node);
      const [object] = objectsOf(made);
      return object && isOnly(made, object) ? structs.structOf(object) : undefined;
    };
    /**
     * The answers tell every object with a form from the rest, and the facts their structs: another object that passes
     * is one of the other values of the facts, which then may pass.
     */
    const testAt = (node: ts.BinaryExpression): SealedInstanceTest | undefined => {
      const said = answers.instanceTest(node);
      if (!said) return undefined;
      const passing = said.passing.flatMap((form) =>
        form.form === "fields" ? (structs.ofLayout(form.layout) ?? []) : [],
      );
      const others = passing.length < said.passing.length ? "maybe" : said.others;
      if (passing.length === 0 && others !== "fail") return undefined;
      const rest = objectsOf(known.expression(node.left)).filter((object) => {
        const maker = structs.structOf(object);
        return !maker || !passing.includes(maker);
      });
      return { passing, others, areAllStructs: !rest.some((object) => structs.structOf(object) || object.isIterable) };
    };

    const same =
      <Stated,>(what: (stated: Stated) => string) =>
      (stated: Stated, implied: Stated): string[] =>
        stated === implied ? [] : [`${what(stated)} in the facts, and ${what(implied)} by the answers`];
    bothWays(differs, "constructions", constructions, view.constructions, constructionAt, (stated, implied) =>
      differing(FIELDS.constructions, stated, implied),
    );
    bothWays(
      differs,
      "generalConstructions",
      constructions,
      view.generalConstructions,
      generalAt,
      same(() => "one body"),
    );
    bothWays(
      differs,
      "literals",
      literals,
      view.literals,
      literalAt,
      same(({ layout }) => `makes ${layout.name}`),
    );
    bothWays(differs, "instanceTests", instanceTests, view.instanceTests, testAt, (stated, implied) =>
      differing(FIELDS.instanceTests, stated, implied),
    );
  };
