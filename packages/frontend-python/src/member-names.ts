// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the methods of a class are called, and the instance that they get. */
import type { Parameter } from "./syntax.js";

/** The methods that read and write a property, or a field of an object of TypeScript. No program can write their names. */
export const getterOf = (property: string): string => `get ${property}`;
export const setterOf = (property: string): string => `set ${property}`;
/** The name that the program gives the method `name`. */
export const writtenMember = (name: string): string => name.slice(name.indexOf(" ") + 1);

/** The first parameter of a method, which mostly has no annotation. */
export function typedInstance(className: string, first: Parameter): Parameter {
  if (first.annotation || first.standard) return first;
  const { position } = first;
  return { ...first, annotation: { kind: "quoted", type: { kind: "name", name: className, position }, position } };
}
