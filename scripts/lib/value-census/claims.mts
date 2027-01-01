// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a run of the program: for each question of an operation, the values to look at,
// and what has to hold of them. A claim that does not hold would become a wrong result in code that relies on it. Where
// an answer leaves a value open there is no claim, and where the run cannot tell one object from another a value shows
// nothing (`UNTOLD`): neither counts as checked. A claim that the run has no value for is counted as that (`UNSEEN`).
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { skipOuterExpressions } from "../../../src/shared/binding-writes.ts";
import { accessClaims } from "./access-claims.mts";
import type { Answers } from "./answers.mts";
import { arraysOf } from "./arrays.mts";
import type { Births } from "./births.mts";
import { callClaims } from "./call-claims.mts";
import { objectsByMaker } from "./checking.mts";
import { type Instances, instancesOf } from "./instances.mts";
import type { Held, Realm, Recorder, Wrong } from "./probes.mts";
import { answering, askedOf, type Question } from "./questions.mts";
import { valueClaims } from "./value-claims.mts";

export interface Claims {
  /**
   * What the answers to a question are held against, for each of them that claims something: the values that show
   * whether it holds, or that the run has none for it.
   */
  of(question: Question): readonly Held[];
  /** What the claims note of the run beside the values that they look at. */
  readonly recorders: readonly Recorder[];
  readonly byFieldsAlone: Instances["byFieldsAlone"];
  /** What is wrong with the objects that a claim took for those of a form, which shows when the run is over. */
  wrongAtEnd(): readonly Wrong[];
}

export function claimsOf(known: KnownTypes, answers: Answers, births: Births, realm: Realm): Claims {
  const objectsAt = objectsByMaker(known, answers);
  const instances = instancesOf(births);
  const arrays = arraysOf(births, realm, objectsAt);
  const checking = { known, answers, births, realm, instances, arrays, objectsAt };
  const ofAccess = accessClaims(checking);
  const ofCall = callClaims(checking);
  const { ofValue, ofInstanceTest } = valueClaims(checking);
  const claims = answering<Held>({
    access: ({ access }) => ofAccess(access),
    call: ({ call, callee }) => ofCall(call, callee),
    instance: ({ test }) => ofInstanceTest(test),
    value: ({ operand }) => ofValue(operand),
  });
  // Of a value that the analysis does not know, the answers claim nothing.
  const held = (question: Question): Held =>
    askedOf(question).some((value) => known.expression(value).open) ? [] : claims(question);
  /** A call reads its callee first: where that is a member, no operation but the call asks how it is found. */
  const readOf = ({ call, callee }: Extract<Question, { readonly ask: "call" }>): readonly Question[] =>
    isAccess(callee) && callee === skipOuterExpressions(call.expression) ? [{ ask: "access", access: callee }] : [];
  return {
    of: (question) => [question, ...(question.ask === "call" ? readOf(question) : [])].map(held),
    recorders: arrays.recorders,
    byFieldsAlone: instances.byFieldsAlone,
    wrongAtEnd: () => [...instances.wrongAtEnd(), ...arrays.wrongAtEnd()],
  };
}
