// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a run of the program: for each question of an operation, the values to look at,
// and what has to hold of them. A claim that does not hold would become a wrong result in code that relies on it. Where
// an answer leaves a value open there is no claim, and where the run cannot tell one object from another a value shows
// nothing (`UNTOLD`): neither counts as checked.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { accessClaims } from "./access-claims.mts";
import type { Answers } from "./answers.mts";
import type { Births } from "./births.mts";
import { callClaims } from "./call-claims.mts";
import { type Instances, instancesOf } from "./instances.mts";
import type { Probe, Realm } from "./probes.mts";
import { answering, askedOf, type Question } from "./questions.mts";
import { valueClaims } from "./value-claims.mts";

export interface Claims {
  /** The values that show whether the answers to a question hold: none where they claim nothing. */
  of(question: Question): readonly Probe[];
  /** The objects that a claim took for those of a layout: what is wrong with them shows when the run is over. */
  readonly instances: Pick<Instances, "byFieldsAlone" | "wrongAtEnd">;
}

export function claimsOf(known: KnownTypes, answers: Answers, births: Births, realm: Realm): Claims {
  const instances = instancesOf(births);
  const checking = { known, answers, births, realm, instances };
  const ofAccess = accessClaims(checking);
  const ofCall = callClaims(checking);
  const { ofValue, ofInstanceTest } = valueClaims(checking);
  const claims = answering<readonly Probe[]>({
    access: ({ access }) => ofAccess(access),
    call: ({ call, callee }) => ofCall(call, callee),
    instance: ({ test }) => ofInstanceTest(test),
    value: ({ operand }) => ofValue(operand),
  });
  return {
    // Of a value that the analysis does not know, the answers claim nothing.
    of: (question) => (askedOf(question).some((value) => known.expression(value).open) ? [] : claims(question)),
    instances,
  };
}
