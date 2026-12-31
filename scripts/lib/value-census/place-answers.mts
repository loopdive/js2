// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers say at one operation that needs a type: whether they name one form for all that reaches
// it, one for each, or none.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import {
  isNullish,
  isPrimitive,
  type Known,
  objectsOf,
  PROTOTYPE_OWNERS,
} from "../../../src/ir/analysis/object-flow/known.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import { type Access, isAccess } from "../../../src/ir/classes/sealed-places.ts";
import { isStoreOnlyTarget } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Answers } from "./answers.mts";
import { type Question, questionsOf, type Use } from "./questions.mts";

/**
 * `direct`: one form for all that reaches the operation. `several`: a form for each, which a test tells apart.
 * `partly`: a form for some, which a test tells from the rest. `closed`: the analysis knows every value, and none has
 * a form. `open`: it does not know every value. `unreached`: no value gets to the operation, so it never runs.
 */
export type Verdict = "unreached" | "direct" | "several" | "partly" | "closed" | "open";

export interface PlaceAnswer {
  readonly verdict: Verdict;
  /** The form, or what stands in the way of one. */
  readonly why: string;
}

const RANK: Readonly<Record<Verdict, number>> = { unreached: 0, direct: 1, several: 2, partly: 3, closed: 4, open: 5 };
const UNREACHED: PlaceAnswer = { verdict: "unreached", why: "" };

const direct = (why: string): PlaceAnswer => ({ verdict: "direct", why });
const closed = (why: string): PlaceAnswer => ({ verdict: "closed", why });
/** `forms`: how many of the values have one. */
const lacking = (forms: number, why: string): PlaceAnswer => ({ verdict: forms > 0 ? "partly" : "closed", why });

const worst = (answers: readonly PlaceAnswer[]): PlaceAnswer =>
  answers.reduce((one, other) => (RANK[other.verdict] > RANK[one.verdict] ? other : one), UNREACHED);

/** `none`: what the operation does where nothing has a form to be told apart by. */
const counted = (forms: number, what: string, none: string): PlaceAnswer => {
  if (forms <= 1) return direct(forms === 0 ? none : what);
  return { verdict: "several", why: `${forms} ${what}s` };
};

const ITERATED_AS_IT_IS: ReadonlySet<string> = new Set(["array", "string"]);
const OBJECT = "Object";

/** What an operation that takes a value as it is has to tell apart: the kinds of primitive value, and any object. */
const kindsOf = ({ types }: Known): ReadonlySet<string> =>
  new Set(
    [...types].filter((type) => !isNullish(type)).map((type) => (isPrimitive(type) ? PROTOTYPE_OWNERS[type]! : OBJECT)),
  );

export function placeAnswers(
  known: KnownTypes,
  answers: Answers,
): (node: ts.Node, operands: readonly ts.Expression[]) => PlaceAnswer {
  const notKnown = ({ open }: Known): PlaceAnswer | undefined => open && { verdict: "open", why: open.reason };

  const ofValue = (operand: ts.Expression, use: Use): PlaceAnswer => {
    const value = known.expression(operand);
    if (value.types.size === 0 || value.open) return notKnown(value) ?? UNREACHED;
    const { kind } = answers.typeOf(value);
    if (use === "iterated" && !ITERATED_AS_IT_IS.has(kind)) return closed(`${kind} that is iterated`);
    const kinds = kindsOf(value);
    if (use === "converted" && kinds.has(OBJECT)) return closed("object that is converted");
    return kind === "dynamic" ? counted(kinds.size, "kind of value", "nothing") : direct(kind);
  };

  const ofInstanceTest = (node: ts.BinaryExpression): PlaceAnswer => {
    const sides = [node.left, node.right].map((side) => known.expression(side));
    const unknown = sides.find((side) => side.types.size === 0 || side.open);
    if (unknown) return notKnown(unknown) ?? UNREACHED;
    const test = answers.instanceTest(node);
    if (!test || test.others === "maybe")
      return lacking(test?.passing.length ?? 0, "prototypes that have to be walked");
    return counted(test.others === "none" || test.passing.length === 0 ? 1 : 2, "answer", "");
  };

  const ofAccess = (node: Access): PlaceAnswer => {
    const receiver = known.expression(node.expression);
    if (receiver.types.size === 0 || receiver.open) return notKnown(receiver) ?? UNREACHED;
    const keys = answers.keysOf(node);
    if (!keys) return closed("key that is not spelled");
    if (keys.length === 0) return UNREACHED;
    const places = keys.map((key) => answers.accessOf(receiver, key, !isStoreOnlyTarget(node)));
    const found = places.flatMap((place) => place.found);
    const [unknown] = places.flatMap((place) => place.unknown);
    if (unknown) return lacking(found.length, unknown);
    const kinds = new Set(found.map((each) => each.in));
    return counted(new Set(found.map((each) => each.at)).size, kinds.size === 1 ? found[0]!.in : "place", "throws");
  };

  /** Whether reading the callee can run a getter, so that the read is more than naming the function. */
  const readRunsCode = (callee: ts.Expression): boolean => {
    if (!isAccess(callee)) return false;
    const key = spelledKey(callee);
    return key === undefined || objectsOf(known.expression(callee.expression)).some((object) => object.runsCode(key));
  };

  const ofCall = (node: ts.CallExpression | ts.NewExpression, callee: ts.Expression): PlaceAnswer => {
    const value = known.expression(callee);
    if (value.types.size === 0 || value.open) return notKnown(value) ?? UNREACHED;
    const { functions, hasUnnamed } = answers.targetsOf(value, ts.isNewExpression(node));
    const read = readRunsCode(callee) ? [ofAccess(callee as Access)] : [];
    // Two functions of one text are one target: the call runs the same code with what each has closed over.
    const codes = new Set(functions.map(({ origin }) => origin.at)).size;
    const targets = hasUnnamed ? lacking(codes, "function that nothing names") : counted(codes, "target", "throws");
    return worst([targets, ...read]);
  };

  const answerTo = (question: Question): PlaceAnswer => {
    if (question.ask === "access") return ofAccess(question.access);
    if (question.ask === "call") return ofCall(question.call, question.callee);
    return question.ask === "instance" ? ofInstanceTest(question.test) : ofValue(question.operand, question.use);
  };

  return (node, operands) => worst(questionsOf(known, node, operands).map(answerTo));
}
