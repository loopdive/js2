// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What a claim of the answers is held against a run with: the answers and the analysis that they are of, and
// what the run tells of its objects.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { isArray } from "../../../src/ir/analysis/object-flow/known.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import type { ts } from "../../../src/ts-api.ts";
import type { Answers, ObjectForm } from "./answers.mts";
import type { Arrays } from "./arrays.mts";
import type { Births } from "./births.mts";
import type { Instances } from "./instances.mts";
import type { Realm } from "./probes.mts";

/** An object of the analysis, with the form that the answers give it. */
export interface Formed {
  readonly object: AbstractObject;
  readonly form: ObjectForm | undefined;
}

export interface Checking {
  readonly known: KnownTypes;
  readonly answers: Answers;
  readonly births: Births;
  readonly realm: Realm;
  readonly instances: Instances;
  readonly arrays: Arrays;
  /**
   * What each code of the program makes many of, its instances or its arrays, by the code as `Births.makerOf` names
   * it: one object of the analysis for each context, which the run does not tell apart.
   */
  readonly objectsAt: ReadonlyMap<ts.Node, readonly Formed[]>;
}

/** Whether the form speaks of what the object stands for: an array form names its object, and a layout is of one. */
export function standsFor({ object, form: own }: Formed, form: ObjectForm): boolean {
  if (form.form === "array") return object === form.object;
  return form.form === "fields" && own?.form === "fields" && own.layout === form.layout;
}

export function objectsByMaker({ flow }: KnownTypes, answers: Answers): Checking["objectsAt"] {
  const objects = new Map<ts.Node, Formed[]>();
  for (const object of flow.objects()) {
    const { at } = object.origin;
    const isOfMany = flow.canBeSealed(object) || isArray(object) || object.isTypedArray;
    if (typeof at !== "string" && isOfMany)
      objects.set(at, [...(objects.get(at) ?? []), { object, form: answers.layoutOf(object) }]);
  }
  return objects;
}
