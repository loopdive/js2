// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the tests of the run check share (`scripts/lib/value-census/run-check.mts`): answers that a test
// changes by hand into a claim that is false in its program, and what the run has to say of each.
import { expect } from "vitest";
import type { Answers, ValueType } from "../../scripts/lib/value-census/answers.mts";
import { runSaid } from "../../scripts/lib/value-census/checks.mts";
import type { RunOptions } from "../../scripts/lib/value-census/run-check.mts";
import type { ArrayKind } from "../../src/ir/analysis/object-flow/array-forms.js";
import type { AbstractObject } from "../../src/ir/analysis/object-flow/objects.js";
import type { SealedLayout } from "../../src/ir/analysis/object-flow/sealed-layouts.js";
import type { ts } from "../../src/ts-api.js";
import { type Analysis, unplaced } from "./value-census.js";

export type Change = (analysis: Analysis) => Partial<Answers>;

/** A claim that is false in a program, and what the run says of it. */
export interface FalseClaim {
  readonly change: Change;
  readonly says: string | readonly string[];
}

type TypeOf<Kind extends ValueType["kind"]> = Extract<ValueType, { readonly kind: Kind }>;

/** The answers with another type for each value whose type is of `kind`. */
export const retyped =
  <Kind extends ValueType["kind"]>(kind: Kind, other: (type: TypeOf<Kind>, analysis: Analysis) => ValueType): Change =>
  (analysis) => ({
    typeOf(value) {
      const type = analysis.answers.typeOf(value);
      return type.kind === kind ? other(type as TypeOf<Kind>, analysis) : type;
    },
  });

/** The answers with another kind for the arrays of each kind, wherever they name one: no answer contradicts another. */
export const rekinded =
  (other: (kind: ArrayKind) => ArrayKind): Change =>
  ({ answers }) => ({
    typeOf(value) {
      const type = answers.typeOf(value);
      return type.kind === "array" ? { ...type, ...other(type) } : type;
    },
    layoutOf(object) {
      const form = answers.layoutOf(object);
      return form?.form === "array" ? { ...form, kind: other(form.kind) } : form;
    },
    accessOf(receiver, key, isRead) {
      const answer = answers.accessOf(receiver, key, isRead);
      const found = answer.found.map((place) =>
        place.in === "element" && place.at !== "String" ? { in: "element" as const, at: other(place.at) } : place,
      );
      return { ...answer, found };
    },
  });

/** The layout that the answers give the instances of a constructor. */
export function layoutNamed({ known, answers }: Analysis, name: string): SealedLayout {
  for (const object of known.flow.objects()) {
    const form = answers.layoutOf(object);
    if (form?.form === "fields" && form.layout.name === name) return form.layout;
  }
  throw new Error(`the answers have no layout of ${name}`);
}

/** The object that the analysis has for what the code `at` makes in a role, as `ProgramFlow.madeWith` names it. */
export function objectAt({ known: { flow } }: Analysis, role: string, is: (at: ts.Node) => boolean): AbstractObject {
  for (const object of flow.objects()) {
    const { at } = object.origin;
    if (typeof at !== "string" && is(at) && flow.madeWith(object, role) === object) return object;
  }
  throw new Error(`the analysis has no ${role} of such code`);
}

/** What a run says is wrong, without the places. */
export const brokenIn = (analysis: Analysis, change: Change, options?: Partial<RunOptions>): string[] =>
  unplaced(analysis.run(change(analysis), options).wrong);

/** The run reports the claim, and fails for nothing else. */
export function expectBroken(analysis: Analysis, { change, says }: FalseClaim, options?: Partial<RunOptions>): void {
  const checked = analysis.run(change(analysis), options);
  for (const line of [says].flat()) expect(checked.wrong.join("\n")).toContain(line);
  expect(checked.errors).toEqual([]);
  expect(runSaid(checked).failure).toBe(`${checked.wrong.length} claims broken`);
}
