// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the definitions and names of a program have to look like for the typed translation. */
import { refuse } from "./diagnostics.js";
import type { ClassDefinition, Expression, FunctionDefinition, Node, Parameter, Statement } from "./syntax.js";

/** `takesObjects`: a parameter without a type takes any object. */
export function requireTypedFunction(definition: FunctionDefinition, takesObjects: boolean): void {
  if (definition.isAsync) refuse("async functions require evaluated Python", definition);
  refuseDecorators(definition);
  for (const { rest, standard, isMade, annotation, name, position } of definition.parameters) {
    if (rest) refuse(`the parameter '${rest}${name}' is not supported`, { position });
    if (!annotation && !takesObjects) refuse(`the parameter '${name}' needs a type`, { position });
    if (standard && !isMade && !isConstant(standard))
      refuse("a default has to be a number, a string, bytes, a truth value, () or None", standard);
  }
}

export function requireTypedClass(definition: ClassDefinition): void {
  refuseDecorators(definition);
  for (const { name, value } of definition.classKeywords ?? [])
    refuse(name === "metaclass" ? "a metaclass is not supported" : "class keywords are not supported", value);
  const [base] = definition.bases ?? [];
  if (base) refuse("a class that extends another one is not supported", base);
  for (const statement of definition.body ?? []) requireMember(statement);
}

/** A class without code of its own, whose base is an exception. */
export function requireExceptionClass(definition: ClassDefinition): void {
  refuseDecorators(definition);
  const [, second] = definition.bases ?? [];
  if (second) refuse("a class that extends two others is not supported", second);
  const isEmpty = (statement: Statement): boolean =>
    statement.kind === "pass" ||
    (statement.kind === "expression" && ["str", "ellipsis"].includes(statement.value.kind));
  const code = definition.body?.find((statement) => !isEmpty(statement));
  if (code) refuse("an exception with code of its own is not supported", code);
}

/** `__match_args__ = …` in a class. */
export const isMatchArgs = (statement: Statement): boolean =>
  statement.kind === "assign" && statement.target.kind === "name" && statement.target.name === "__match_args__";

function requireMember(statement: Statement): void {
  if (statement.kind === "function" && !statement.isStatic && !statement.parameters.length)
    refuse(`the method '${statement.name}' needs a parameter for the instance`, statement);
  if (statement.kind === "assign" && !isMatchArgs(statement))
    refuse("a value of the class itself is not supported", statement);
  const isMember = ["function", "declaration", "pass"].includes(statement.kind);
  const isText = statement.kind === "expression" && statement.value.kind === "str";
  if (!isMember && !isText && !isMatchArgs(statement)) refuse("code in a class is not supported", statement);
}

export const typeOfParameter = (parameter: Parameter): NonNullable<Parameter["annotation"]> =>
  parameter.annotation ?? refuse(`the parameter '${parameter.name}' needs a type`, parameter);

function refuseDecorators({
  decorators,
  typeParameters,
}: {
  readonly decorators?: readonly Node[];
  readonly typeParameters?: readonly Node[];
}): void {
  if (typeParameters) refuse("type parameters require evaluated Python", typeParameters[0]!);
  if (decorators?.length) refuse("decorators are not supported", decorators[0]!);
}

function isConstant(value: Expression): boolean {
  if (value.kind === "tuple") return !value.elements.length;
  if (value.kind === "negate") return value.operand.kind === "int" || value.operand.kind === "float";
  // No program can write such a name: it is the variable of an enum's member (`enums.ts`).
  if (value.kind === "name") return value.name.includes(".");
  return ["int", "float", "bool", "str", "bytes", "none"].includes(value.kind);
}
