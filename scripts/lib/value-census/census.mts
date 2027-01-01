// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The census of one compile: for each place in the program's own files, what the finished code does there,
// what the answers of the analysis alone say, and whether today's facts state anything.
import { typedOperations } from "../../../src/compiler/typed-operations.ts";
import type { SealedFacts, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { ProgramObjects } from "../../../src/ir/classes/sealed-program.ts";
import type { PreparedIrProgram } from "../../../src/ir/program/prepared-contracts.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Answers } from "./answers.mts";
import { type CodeProof, codeProofs } from "./code-proofs.mts";
import { placeAnswers, type Verdict, worst } from "./place-answers.mts";
import { ownFiles, placeOf } from "./places.mts";
import { answering, type Question, questionsOf } from "./questions.mts";

export interface CensusRow {
  /** File, line, column from 0, and end. */
  readonly place: string;
  readonly text: string;
  readonly code: CodeProof;
  /** The worst answer to the questions that the operations at the place ask, and the kind of question that got it. */
  readonly answer: Verdict;
  readonly asks: Question["ask"];
  readonly why: string;
  /**
   * Whether today's facts state something at what a question of the place asks about: for all its runs, or only in a
   * body for some calls. They state the type of a value by a function, which is not asked here.
   */
  readonly facts: "all" | "body" | "none";
}

const states = (view: SealedView): ((question: Question) => boolean) =>
  answering({
    access: ({ access }) =>
      view.accesses.has(access) || view.choices.has(access) || view.indexed.has(access) || view.keptReads.has(access),
    call: ({ call }) =>
      ts.isNewExpression(call)
        ? view.constructions.has(call) || view.generalConstructions.has(call)
        : view.calls.has(call) || view.mixedCalls.has(call),
    instance: ({ test }) => view.instanceTests.has(test),
    value: () => false,
  });

function factsAt(facts: SealedFacts, questions: readonly Question[]): CensusRow["facts"] {
  if (questions.some(states(facts))) return "all";
  return [...facts.bodies.values()].some((view) => questions.some(states(view))) ? "body" : "none";
}

/** `answers`: those of the analysis of the compile. One row for each place. */
export function censusOf(
  { types, facts }: ProgramObjects,
  program: PreparedIrProgram,
  answers: Answers,
): readonly CensusRow[] {
  const asked = new Map<string, { readonly text: string; readonly questions: readonly Question[] }>();
  for (const file of ownFiles(types.sources))
    for (const { node, operands } of typedOperations(file)) {
      const place = placeOf(node, file);
      const { text = node.getText(file).replace(/\s+/g, " ").slice(0, 70), questions = [] } = asked.get(place) ?? {};
      asked.set(place, { text, questions: [...questions, ...questionsOf(types, node, operands)] });
    }
  const proofAt = codeProofs(program, (place) => asked.has(place));
  const answerTo = placeAnswers(types, answers);
  return [...asked].map(([place, { text, questions }]): CensusRow => {
    const { ask, verdict, why } = worst(questions.map((question) => ({ ask: question.ask, ...answerTo(question) })));
    return { place, text, code: proofAt(place), answer: verdict, asks: ask, why, facts: factsAt(facts, questions) };
  });
}
