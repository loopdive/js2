// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `@property`, `@x.setter`, `@staticmethod` and `@classmethod`, before types are known. A property becomes the methods
 * `get x` and `set x`, which no program can write and a field of an object of TypeScript has too. No class of the program
 * has another one below it, so `cls` is the class itself and a class method is a static one.
 */
import { refuse } from "./diagnostics.js";
import { withInitialSetters } from "./initial-setters.js";
import { getterOf, setterOf, typedInstance } from "./member-names.js";
import { innerNames, localNames, renamed } from "./names.js";
import type { ClassDefinition, Expression, FunctionDefinition, Statement } from "./syntax.js";
import { writtenName } from "./written-code.js";

/** `statements` with other methods in the place of those with these decorators. */
export function withMemberKinds(statements: readonly Statement[]): readonly Statement[] {
  const isPlain = ({ decorators }: FunctionDefinition): boolean => !decorators?.length;
  if (!statements.some((each) => each.kind === "class" && !each.methods.every(isPlain))) return statements;
  const names = localNames(statements);
  return statements.map((statement) => (statement.kind === "class" ? withPlainMethods(statement, names) : statement));
}

/** `names`: those that the module defines, which can be other decorators. */
function withPlainMethods(definition: ClassDefinition, names: ReadonlySet<string>): ClassDefinition {
  const properties = new Set<string>();
  const methods = new Set(definition.methods.filter(({ decorators }) => !decorators?.length).map(({ name }) => name));
  const made = new Map<Statement, FunctionDefinition>();
  const isOther = (decorator: Expression): boolean => [names, methods].some((all) => all.has(writtenName(decorator)));
  for (const method of definition.methods)
    made.set(method, method.decorators?.some(isOther) ? method : plainMethod(definition.name, method, properties));
  const twice = definition.methods.find(({ name }) => properties.has(name) && methods.has(name));
  if (twice) refuse(`'${twice.name}' is a property and a method`, twice);
  return {
    ...definition,
    methods: withInitialSetters([...made.values()]),
    body: definition.body?.map((statement) => made.get(statement) ?? statement),
  };
}

/** `properties`: those in front of the method. */
function plainMethod(className: string, method: FunctionDefinition, properties: Set<string>): FunctionDefinition {
  const { name, parameters, decorators: [decorator, ...others] = [] } = method;
  if (!decorator || others.length || name.startsWith("__")) return method;
  const plain = { ...method, decorators: undefined };
  const accessor = (accessorName: string, count: number): FunctionDefinition => {
    const [self, ...given] = parameters;
    if (parameters.length !== count || self?.standard || given.some(({ only }) => only === "keyword"))
      refuse(
        `'${name}' takes ${count === 1 ? "the instance alone" : "the instance and a value"} as a part of a property`,
        method,
      );
    return { ...plain, name: accessorName, parameters: [typedInstance(className, self!), ...given] };
  };
  switch (writtenName(decorator)) {
    case "property":
      properties.add(name);
      return accessor(getterOf(name), 1);
    case `${name}.setter`:
      if (!properties.has(name)) refuse(`there is no property '${name}' in front of this`, decorator);
      return accessor(setterOf(name), 2);
    case "staticmethod":
      return { ...plain, isStatic: true };
    case "classmethod":
      return { ...withClass(className, plain), isStatic: true };
    default:
      return method;
  }
}

/** `method` without its first parameter, for which the class itself stands. */
function withClass(className: string, method: FunctionDefinition): FunctionDefinition {
  const [own, ...parameters] = method.parameters;
  if (!own) return refuse(`the method '${method.name}' needs a parameter for the class`, method);
  const body = renamed(method.body, new Map([[own.name, className]]));
  const bound = [...parameters.map(({ name }) => name), ...localNames(method.body), ...innerNames(method.body)];
  const taken = bound.find((name) => name === own.name || name === className);
  if (taken) refuse(`'${taken}' is the class here and cannot be a variable`, method);
  return { ...method, parameters, body };
}
