// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts held against answers that are false: the comparison (`scripts/lib/value-census/todays-facts.mts`)
// reports a false answer to each of the questions, and each part of an answer, on a program whose facts state what
// the answer is asked for.
import { beforeAll, describe, expect, it } from "vitest";
import type { Answers } from "../scripts/lib/value-census/answers.mts";
import { PARTS } from "./helpers/census-programs.js";
import { type Analysis, analysed, SLOW, unplaced } from "./helpers/value-census.js";

interface FalseAnswer<Question extends keyof Answers> {
  readonly what: string;
  /** The question answered falsely, with the real answers to change. */
  answer(real: Answers): Answers[Question];
  /** What the comparison says of it in `PARTS`. */
  readonly says: string;
}

const UNIMPLIED = "the facts have a statement that the answers do not imply";
const X_IN_FIELD = "x of Point is in field, and";

const FALSE_ANSWERS: { readonly [Question in keyof Answers]: readonly FalseAnswer<Question>[] } = {
  keysOf: [
    {
      what: "a name more",
      answer: (real) => (access) => real.keysOf(access)?.concat("other"),
      says: "choices: the key can mean other by the answers",
    },
    {
      what: "no names",
      answer: () => () => undefined,
      says: `choices: ${UNIMPLIED}`,
    },
  ],
  typeOf: [
    {
      what: "every array as one that grows",
      answer: (real) => (value) => {
        const type = real.typeOf(value);
        return type.kind === "array" ? { ...type, form: "growing", elements: "value" } : type;
      },
      says: "arrays.accesses: form is fixed in the facts, and growing by the answers",
    },
    {
      what: "every value as one that can be undefined",
      answer: (real) => (value) => ({ ...real.typeOf(value), nullable: "undefined" }),
      says: "arrays.accesses: mayBeNullish is false in the facts, and true by the answers",
    },
  ],
  layoutOf: [
    {
      what: "no form of any object",
      answer: () => () => undefined,
      says: "no object has the layout of the struct Point",
    },
    {
      what: "a field less",
      answer: (real) => (object) => {
        const form = real.layoutOf(object);
        if (form?.form !== "fields") return form;
        return { ...form, layout: { ...form.layout, fields: form.layout.fields.slice(1) } };
      },
      says: "the struct is Point { x: int32; y: int32 }, and by the answers Point { y: int32 }",
    },
  ],
  accessOf: [
    {
      what: "no place",
      answer:
        (real) =>
        (...asked) => ({ ...real.accessOf(...asked), found: [] }),
      says: `${X_IN_FIELD} by the answers lookup`,
    },
    {
      what: "another place",
      answer:
        (real) =>
        (...asked) => ({ ...real.accessOf(...asked), found: [{ in: "element", at: "String" }] }),
      says: `${X_IN_FIELD} by the answers undefined`,
    },
    {
      what: "null or undefined as a receiver",
      answer:
        (real) =>
        (...asked) => ({ ...real.accessOf(...asked), mayBeNullish: true }),
      says: "accesses: mayBeNullish is false in the facts, and true by the answers",
    },
    {
      what: "code that the access runs",
      answer:
        (real) =>
        (...asked) => ({ ...real.accessOf(...asked), canRunCode: true }),
      says: `${X_IN_FIELD} by the answers the access can run code`,
    },
    {
      what: "a value without a place",
      answer:
        (real) =>
        (...asked) => ({ ...real.accessOf(...asked), unknown: ["made up"] }),
      says: `${X_IN_FIELD} the answers do not know where: made up`,
    },
  ],
  targetsOf: [
    {
      what: "no function",
      answer: () => () => ({ functions: [], hasUnnamed: false, mayThrow: false }),
      says: `generalConstructions: ${UNIMPLIED}`,
    },
    {
      what: "a function that nothing names",
      answer:
        (real) =>
        (...asked) => ({ ...real.targetsOf(...asked), hasUnnamed: true }),
      says: `calls: ${UNIMPLIED}`,
    },
    {
      what: "a callee that a call throws for",
      answer:
        (real) =>
        (...asked) => ({ ...real.targetsOf(...asked), mayThrow: true }),
      says: "calls: lacksMethod is never in the facts, and until stored by the answers",
    },
  ],
  instanceTest: [
    {
      what: "nothing that passes",
      answer: () => () => ({ passing: [], others: "fail" }),
      says: "instanceTests: passing is [Point] in the facts, and [] by the answers",
    },
    {
      what: "no answer",
      answer: () => () => undefined,
      says: `instanceTests: ${UNIMPLIED}`,
    },
  ],
};

const CASES = (Object.keys(FALSE_ANSWERS) as (keyof Answers)[]).flatMap((question) =>
  (FALSE_ANSWERS[question] as readonly FalseAnswer<keyof Answers>[]).map((each) => ({ question, ...each })),
);

describe("#10777 today's facts against answers that are false", () => {
  let parts: Analysis;
  beforeAll(async () => {
    parts = await analysed(PARTS);
  }, SLOW);

  it.each(CASES)("report a false answer of $question: $what", ({ question, answer, says }) => {
    expect(unplaced(parts.compare({ [question]: answer(parts.underToday) }).different)).toContain(says);
  });

  it("agree with the answers as they are", () => {
    expect(parts.compare()).toMatchObject({ different: [], more: [] });
  });
});
