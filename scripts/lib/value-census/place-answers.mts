// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers say to one question of an operation that needs a type: whether they name one form for all
// that reaches it, one for each, or none. Every verdict rests on an answer, so that a run can show it wrong
// (`claims.mts`): nothing here reads the flow but to ask whether a value is known at all.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { Known } from "../../../src/ir/analysis/object-flow/known.ts";
import { type Access, isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { isStoreOnlyTarget } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Answers } from "./answers.mts";
import { OBJECT_KIND } from "./object-forms.mts";
import { answering, askedOf, type Question, type Use } from "./questions.mts";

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

/** Of the answers to the questions of one place: it has a form only where each of them has. */
export const worst = <Answered extends PlaceAnswer>(answers: readonly Answered[]): Answered =>
  answers.reduce((one, other) => (RANK[other.verdict] > RANK[one.verdict] ? other : one));

const direct = (why: string): PlaceAnswer => ({ verdict: "direct", why });
const closed = (why: string): PlaceAnswer => ({ verdict: "closed", why });
/** `forms`: how many of the values have one. */
const lacking = (forms: number, why: string): PlaceAnswer => ({ verdict: forms > 0 ? "partly" : "closed", why });
/** `forms`: how many there are to tell apart, at least one; `what`: each of them. */
const told = (forms: number, what: string): PlaceAnswer =>
  forms > 1 ? { verdict: "several", why: `${forms} ${what}s` } : direct(what);

/** The answer where the analysis does not know every value that gets there, or knows that none does. */
const whereNotKnown = ({ types, open }: Known): PlaceAnswer | undefined =>
  open ? { verdict: "open", why: open.reason } : types.size === 0 ? UNREACHED : undefined;

const ITERATED_AS_IT_IS: ReadonlySet<string> = new Set(["array", "string"]);

export function placeAnswers(known: KnownTypes, answers: Answers): (question: Question) => PlaceAnswer {
  const ofValue = (operand: ts.Expression, use: Use): PlaceAnswer => {
    // The answers name the places of properties by their names, and not which of them an object has.
    if (use === "listed") return closed("properties that are listed");
    const { kind, kinds } = answers.typeOf(known.expression(operand));
    if (use === "iterated" && !ITERATED_AS_IT_IS.has(kind)) return closed(`${kind} that is iterated`);
    if (use === "converted" && kinds.includes(OBJECT_KIND)) return closed("object that is converted");
    if (kind !== "dynamic") return direct(kind);
    return kinds.length === 0 ? direct("nothing") : told(kinds.length, "value kind");
  };

  const ofInstanceTest = (node: ts.BinaryExpression): PlaceAnswer => {
    const test = answers.instanceTest(node);
    if (!test || test.others === "maybe")
      return lacking(test?.passing.length ?? 0, "prototypes that have to be walked");
    return told(test.others === "none" || test.passing.length === 0 ? 1 : 2, "answer");
  };

  const ofAccess = (node: Access): PlaceAnswer => {
    const receiver = known.expression(node.expression);
    const keys = answers.keysOf(node);
    if (!keys) return closed("key that is not spelled");
    if (keys.length === 0) return UNREACHED;
    const places = keys.map((key) => answers.accessOf(receiver, key, !isStoreOnlyTarget(node)));
    // The same object under two names is two places.
    const found = places.flatMap((place) => place.found);
    const [unknown] = places.flatMap((place) => place.unknown);
    if (unknown) return lacking(found.length, unknown);
    if (found.length === 0) return direct("throws");
    return told(found.length, new Set(found.map((each) => each.in)).size === 1 ? found[0]!.in : "place");
  };

  /** Whether reading the callee can run a getter, so that the read is more than naming the function. */
  const readRunsCode = (callee: ts.Expression): callee is Access => {
    if (!isAccess(callee)) return false;
    const receiver = known.expression(callee.expression);
    const keys = answers.keysOf(callee);
    return !keys || keys.some((key) => answers.accessOf(receiver, key, true).canRunCode);
  };

  const ofCall = (node: ts.CallExpression | ts.NewExpression, callee: ts.Expression): PlaceAnswer => {
    const { functions, hasUnnamed } = answers.targetsOf(known.expression(callee), ts.isNewExpression(node));
    // Two functions of one text are one target: the call runs the same code with what each has closed over.
    const codes = new Set(functions.map(({ origin }) => origin.at)).size;
    const named = codes === 0 ? direct("throws") : told(codes, "target");
    const targets = hasUnnamed ? lacking(codes, "function that nothing names") : named;
    return readRunsCode(callee) ? worst([targets, answer({ ask: "access", access: callee })]) : targets;
  };

  const answerTo = answering<PlaceAnswer>({
    access: ({ access }) => ofAccess(access),
    call: ({ call, callee }) => ofCall(call, callee),
    instance: ({ test }) => ofInstanceTest(test),
    value: ({ operand, use }) => ofValue(operand, use),
  });

  /** Where one of the values that the question is about is not known, nothing else is asked. */
  function answer(question: Question): PlaceAnswer {
    const [notKnown] = askedOf(question).flatMap((value) => whereNotKnown(known.expression(value)) ?? []);
    return notKnown ?? answerTo(question);
  }
  return answer;
}
