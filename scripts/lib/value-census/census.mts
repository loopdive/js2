// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The census of one compile: for each place in the program's own files, what the finished code does there,
// what the answers of the analysis alone say, and whether today's facts state anything.
import { typedOperations } from "../../../src/compiler/typed-operations.ts";
import type { SealedFacts, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { ObjectAnalysis } from "../../../src/ir/classes/sealed-program.ts";
import type { PreparedIrProgram } from "../../../src/ir/program/prepared-contracts.ts";
import type { ts } from "../../../src/ts-api.ts";
import type { Answers } from "./answers.mts";
import { type CodeProof, codeProofs } from "./code-proofs.mts";
import { placeAnswers, type Verdict, worst } from "./place-answers.mts";
import { ownFiles, placeOf, shortText } from "./places.mts";
import { answering, type Question, questionsOf } from "./questions.mts";
import { statesAt } from "./stated-facts.mts";

export interface CensusRow {
  readonly file: string;
  /** The file, and in it line, column from 0, and end. */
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

/** The node that today's facts would state something at. */
const statedAt = answering<ts.Node | undefined>({
  access: ({ access }) => access,
  call: ({ call }) => call,
  instance: ({ test }) => test,
  value: () => undefined,
});

function factsAt(facts: SealedFacts, questions: readonly Question[]): CensusRow["facts"] {
  const nodes = questions.flatMap((question) => statedAt(question) ?? []);
  const states = (view: SealedView): boolean => nodes.some((node) => statesAt(view, node));
  if (states(facts)) return "all";
  return [...facts.bodies.values()].some(states) ? "body" : "none";
}

interface Asked {
  readonly file: string;
  readonly text: string;
  readonly questions: readonly Question[];
}

/** `answers`: those of the analysis of the compile. One row for each place. */
export function censusOf(
  { known, facts }: ObjectAnalysis,
  program: PreparedIrProgram,
  answers: Answers,
): readonly CensusRow[] {
  const asked = new Map<string, Asked>();
  for (const file of ownFiles(known.sources))
    for (const { node, operands } of typedOperations(file)) {
      const place = placeOf(node, file);
      const { text = shortText(node.getText(file)), questions = [] } = asked.get(place) ?? {};
      asked.set(place, { file: file.fileName, text, questions: [...questions, ...questionsOf(known, node, operands)] });
    }
  const proofAt = codeProofs(program, (place) => asked.has(place));
  const answerTo = placeAnswers(known, answers);
  return [...asked].map(([place, { file, text, questions }]): CensusRow => {
    const { ask, verdict, why } = worst(questions.map((question) => ({ ask: question.ask, ...answerTo(question) })));
    const code = proofAt(place);
    return { file, place, text, code, answer: verdict, asks: ask, why, facts: factsAt(facts, questions) };
  });
}
