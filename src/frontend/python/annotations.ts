// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Annotations where Python evaluates them: what they name has to be bound there, and to be the type it looks like. */
import type { PythonBody } from "./body.js";
import { refuse } from "./diagnostics.js";
import type { Annotation, ClassDefinition, FunctionDefinition } from "./syntax.js";
import { typeOfParameter } from "./typed-subset.js";

/** `members`: the names that the class around the annotation gives another meaning. */
export function requireBound(body: PythonBody, annotation: Annotation, members?: ReadonlySet<string>): void {
  if (body.module.defersAnnotations) return;
  const requireName = (name: string): void => {
    if (members?.has(name)) refuse(`'${name}' can be the method of the class here`, annotation);
    if (body.module.class(name) || (name === "Any" && body.module.knowsAny)) body.useOfModule(name, annotation);
  };
  if (annotation.kind === "name") requireName(annotation.name);
  else if (annotation.kind === "list") {
    requireName("list");
    requireBound(body, annotation.element, members);
  } else if (annotation.kind === "set") {
    requireName(annotation.name);
    requireBound(body, annotation.element, members);
  } else if (annotation.kind === "dict") {
    requireName("dict");
    requireBound(body, annotation.key, members);
    requireBound(body, annotation.value, members);
  } else if (annotation.kind === "iterator") {
    body.useOfModule(annotation.name, annotation);
    requireBound(body, annotation.element, members);
  } else if (annotation.kind === "tuple") {
    requireName("tuple");
    for (const element of annotation.elements) requireBound(body, element, members);
  } else if (annotation.kind === "union") {
    if (annotation.types.some(({ kind }) => kind === "quoted"))
      refuse("write the quotes around the whole type: 'X | Y'", annotation);
    for (const type of annotation.types) requireBound(body, type, members);
  } else if (annotation.kind === "optional") {
    if (annotation.type.kind === "quoted") refuse("write the quotes around the whole type: 'X | None'", annotation);
    requireBound(body, annotation.type, members);
  }
}

export function requireSignature(
  body: PythonBody,
  { parameters, returns }: FunctionDefinition,
  members?: ReadonlySet<string>,
): void {
  for (const parameter of parameters) requireBound(body, typeOfParameter(parameter), members);
  if (returns) requireBound(body, returns, members);
}

export function requireMembers(body: PythonBody, { fields, methods }: ClassDefinition): void {
  const members = new Set(methods.map(({ name }) => name));
  for (const { annotation } of fields) requireBound(body, annotation, members);
  for (const method of methods) requireSignature(body, method, members);
}
