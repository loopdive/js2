// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a value and of an `instanceof` when the program runs: the value has the type that
// `typeOf` names, and the test gives what `instanceTest` says of the objects that the run can tell.
import type { ArrayKind } from "../../../src/ir/analysis/object-flow/array-forms.ts";
import { lazily } from "../../../src/shared/lazily.ts";
import type { ts } from "../../../src/ts-api.ts";
import { fits, holdsElement, isArrayOf } from "../run-values.mts";
import type { ObjectForm, ValueType } from "./answers.mts";
import { OBJECT_KIND } from "./object-forms.mts";
import { HOLDS, isNullish, isObject, named, type Probe, type Seen, UNTOLD } from "./probes.mts";
import { type Checking, reaches, RUNS } from "./run-members.mts";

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

/** How many elements of an array are looked at each time that it is met. */
const MOST_ELEMENTS = 16;

/** What an array of the run has that one of the kind does not; undefined where it is one. */
function differsFromKind(kind: ArrayKind, value: unknown): string | undefined {
  if (!isArrayOf(kind, value)) return `is ${named(value)}, no ${kind.form} array of ${kind.elements}`;
  const elements = value as ArrayLike<unknown>;
  for (let at = 0; at < Math.min(elements.length, MOST_ELEMENTS); at++) {
    const has = Object.getOwnPropertyDescriptor(elements, at);
    if (has && "value" in has && !holdsElement(kind, has.value))
      return `has ${String(has.value)} at ${at}, in a ${kind.form} array of ${kind.elements}`;
  }
  return undefined;
}

export interface ValueClaims {
  ofValue(operand: ts.Expression): readonly Probe[];
  ofInstanceTest(test: ts.BinaryExpression): readonly Probe[];
}

export function valueClaims({ known, answers, births, realm, instances }: Checking): ValueClaims {
  const ofValue = (operand: ts.Expression): readonly Probe[] => {
    const value = known.expression(operand);
    const type = answers.typeOf(value);
    if (!realm.sees(operand) || (isAnything(type) && reaches(value))) return [];
    const claimed = type.kind === "instance" ? instances.claim(type.layouts) : undefined;
    /** What a value of the type's kind has that the type does not say. */
    const differs = (real: unknown): string | undefined => {
      if (type.kind === "array") return differsFromKind(type, real);
      const why = claimed && instances.whyNot(real, claimed);
      if (claimed && !why) instances.keep(real as object, claimed);
      return why && `is an object that ${why}`;
    };
    const see = (real: unknown): Seen => {
      if (!reaches(value)) return RUNS;
      if (!fits(type, real)) return `is ${named(real)}, no ${type.kind}`;
      if (isNullish(real)) return HOLDS;
      if (!type.kinds.includes(kindOf(real))) return `is ${named(real)}, none of: ${type.kinds.join(", ")}`;
      return differs(real) ?? HOLDS;
    };
    return [{ at: operand, see }];
  };

  /** How many layouts each declaration has: one for each context that the analysis tells its instances apart by. */
  const layoutsAt = lazily(() => {
    const counts = new Map<ts.Node, number>();
    for (const object of known.flow.objects()) {
      const form = answers.layoutOf(object);
      if (form?.form === "fields") counts.set(form.layout.declaration, (counts.get(form.layout.declaration) ?? 0) + 1);
    }
    return counts;
  });

  /** Whether a value of the run is an object of the form; undefined where the run cannot tell. */
  const isOfForm = (form: ObjectForm, value: unknown): boolean | undefined => {
    if (form.form === "array") return isArrayOf(form.kind, value) ? undefined : false;
    if (form.form !== "fields") {
      const one = form.form === "one" ? births.of(form.object) : realm.builtIn(form.path);
      return one === undefined ? undefined : value === one;
    }
    const maker = isObject(value) ? births.makerOf(value) : undefined;
    if (!isObject(value) || (maker && maker !== form.layout.declaration)) return false;
    // The instances of two contexts are one to the run.
    return maker && layoutsAt().get(maker) === 1 ? true : undefined;
  };

  const ofInstanceTest = (test: ts.BinaryExpression): readonly Probe[] => {
    if (!realm.sees(test) || !realm.sees(test.left)) return [];
    if (!reaches(known.expression(test.left), known.expression(test.right))) return [{ at: test, see: () => RUNS }];
    const { passing = [], others } = answers.instanceTest(test) ?? {};
    if (!others) return [];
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
