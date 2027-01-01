// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Annotations where Python evaluates them: what they name has to be bound there, and to be the type it looks like. */
import type { PythonBody } from "./body.js";
import { refuse } from "./diagnostics.js";
import { writtenMember } from "./member-names.js";
import type { Annotation, ClassDefinition, FunctionDefinition } from "./syntax.js";

/** The types that `annotation` is made of. */
function partsOf(annotation: Annotation): readonly Annotation[] {
  switch (annotation.kind) {
    case "list":
    case "set":
    case "deque":
    case "iterator":
      return [annotation.element];
    case "dict":
    case "defaultdict":
    case "Counter":
      return [annotation.key, annotation.value];
    case "tuple":
      return annotation.elements;
    case "union":
      return annotation.types;
    case "optional":
      return [annotation.type];
    default:
      return [];
  }
}

/** The name that `annotation` starts with; undefined for `X | Y`. */
function nameOf(annotation: Annotation): string | undefined {
  if (annotation.imported) return annotation.imported.split(".")[0];
  if (annotation.kind === "name" || annotation.kind === "set") return annotation.name;
  return ["list", "dict", "tuple"].includes(annotation.kind) ? annotation.kind : undefined;
}

/** `members`: the names that the class around the annotation gives another meaning. */
export function requireBound(body: PythonBody, annotation: Annotation, members?: ReadonlySet<string>): void {
  const { module } = body;
  if (module.defersAnnotations) return;
  const name = nameOf(annotation);
  const parts = partsOf(annotation);
  if (name) {
    if (members?.has(name)) refuse(`'${name}' can be a member of the class here`, annotation);
    if (annotation.imported || module.class(name) || (name === "Any" && module.knowsAny))
      body.useOfModule(name, annotation);
  } else if (parts.some(({ kind }) => kind === "quoted"))
    refuse(`write the quotes around the whole type: 'X | ${annotation.kind === "union" ? "Y" : "None"}'`, annotation);
  for (const part of parts) requireBound(body, part, members);
}

export function requireSignature(
  body: PythonBody,
  { parameters, returns }: FunctionDefinition,
  members?: ReadonlySet<string>,
): void {
  for (const { annotation } of parameters) if (annotation) requireBound(body, annotation, members);
  if (returns) requireBound(body, returns, members);
}

export function requireMembers(body: PythonBody, { fields, methods, data }: ClassDefinition): void {
  const members = new Set([...methods.map(({ name }) => writtenMember(name)), ...(data?.assigned ?? [])]);
  for (const { annotation } of fields) requireBound(body, annotation, members);
  for (const method of methods) requireSignature(body, method, members);
}
