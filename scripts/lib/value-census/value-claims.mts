// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a value and of an `instanceof` when the program runs: the value has the type that
// `typeOf` names, and the test gives what `instanceTest` says of the objects that the run can tell.
import type { ts } from "../../../src/ts-api.ts";
import { fits, isArrayOf } from "../run-values.mts";
import type { ObjectForm, ValueType } from "./answers.mts";
import { type Checking, standsFor } from "./checking.mts";
import { OBJECT_KIND } from "./object-forms.mts";
import { type Held, HOLDS, isNullish, isObject, named, reaches, RUNS, type Seen, UNSEEN, UNTOLD } from "./probes.mts";
import { atOperand } from "./run-operands.mts";

/** The kind of a value of the run that is not null or undefined, as `ValueType.kinds` names it. */
const KINDS: Readonly<Record<string, string>> = {
  number: "Number",
  string: "String",
  boolean: "Boolean",
  bigint: "BigInt",
  symbol: "Symbol",
};
const kindOf = (value: unknown): string => KINDS[typeof value] ?? OBJECT_KIND;

/** A value that can be of every kind, and null and undefined, has no claim. */
const isAnything = ({ kind, nullable, kinds }: ValueType): boolean =>
  kind === "dynamic" && nullable === "both" && kinds.length > Object.keys(KINDS).length;

export interface ValueClaims {
  ofValue(operand: ts.Expression): Held;
  ofInstanceTest(test: ts.BinaryExpression): Held;
}

export function valueClaims(checking: Checking): ValueClaims {
  const { known, answers, births, realm, instances, arrays, objectsAt } = checking;
  const ofValue = (operand: ts.Expression): Held => {
    const value = known.expression(operand);
    const type = answers.typeOf(value);
    if (isAnything(type) && reaches(value)) return [];
    const claimed = type.kind === "instance" ? instances.claim(type.layouts) : undefined;
    /** What a value of the type's kind has that the type does not say. */
    const differs = (real: unknown): string | undefined => {
      if (type.kind === "array") return arrays.whyNot(type, real);
      const why = claimed && instances.whyNot(real, claimed);
      if (claimed && !why) instances.keep(real as object, claimed);
      return why && `is an object that ${why}`;
    };
    return atOperand(realm, operand, (real) => {
      if (!reaches(value)) return RUNS;
      if (!fits(type, real)) return `is ${named(real)}, no ${type.kind}`;
      if (isNullish(real)) return HOLDS;
      if (!type.kinds.includes(kindOf(real))) return `is ${named(real)}, none of: ${type.kinds.join(", ")}`;
      return differs(real) ?? HOLDS;
    });
  };

  /** Whether a value of the run is an object of the form; undefined where the run cannot tell. */
  const isOfForm = (form: ObjectForm, value: unknown): boolean | undefined => {
    if (form.form === "one" || form.form === "built-in") {
      const one = form.form === "one" ? births.of(form.object) : realm.builtIn(form.path);
      return one === undefined ? undefined : value === one;
    }
    if (!isObject(value) || (form.form === "array" && !isArrayOf(form.kind, value))) return false;
    const maker = births.makerOf(value);
    if (!maker) return undefined;
    // Where only some of what the code makes is of the form, the value can be one of the others.
    const made = objectsAt.get(maker) ?? [];
    const alike = made.filter((each) => standsFor(each, form)).length;
    return alike === 0 ? false : alike === made.length ? true : undefined;
  };

  const ofInstanceTest = (test: ts.BinaryExpression): Held => {
    const isReached = reaches(known.expression(test.left), known.expression(test.right));
    const { passing = [], others } = (isReached && answers.instanceTest(test)) || {};
    if (isReached && !others) return [];
    if (!realm.sees(test) || (isReached && !realm.sees(test.left))) return UNSEEN;
    if (!isReached) return [{ at: test, see: () => RUNS }];
    /** What the test gives for the value; undefined where the answer leaves it open, or the run cannot tell. */
    const passes = (value: unknown): boolean | undefined => {
      const told = passing.map((form) => isOfForm(form, value));
      if (others === "none" || told.includes(true)) return true;
      return others === "fail" && told.every((each) => each === false) ? false : undefined;
    };
    const see = (result: unknown, value: unknown): Seen => {
      const expected = passes(value);
      return expected === undefined ? UNTOLD : result === expected ? HOLDS : `is ${String(result)}`;
    };
    return [{ at: test, first: test.left, see }];
  };

  return { ofValue, ofInstanceTest };
}
