// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `@dataclass`: the class with the methods that Python writes for it, as a program could declare it itself. */
import { methodName } from "./classes.js";
import { type ClassOptions, type Field, fieldOf, optionsOf } from "./dataclass-fields.js";
import { ClassCode, ORDERS } from "./dataclass-methods.js";
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import type { PythonModule } from "./module.js";
import type { ClassDefinition, Expression, FunctionDefinition, Node, Parameter, Statement } from "./syntax.js";
import { requireTypedFunction } from "./typed-subset.js";

/** No program can write these names, and no other language sees them, since they start with `_`. */
const POST_INIT = "_<post init>";
const factoryName = (field: string): string => `_<new ${field}>`;

/** The class that `definition` stands for: itself without the decorator `@dataclass`. */
export function withoutDecorator(module: PythonModule, definition: ClassDefinition): ClassDefinition {
  const options = optionsOf(module, definition);
  return options ? derived(definition, () => dataclassOf(module, definition, options)) : definition;
}

function dataclassOf(module: PythonModule, definition: ClassDefinition, options: ClassOptions): ClassDefinition {
  const { methods, decorators: _, ...rest } = definition;
  const found = (definition.body ?? []).map((statement) => ({
    statement,
    field: fieldOf(module, statement, options),
  }));
  const fields = found.flatMap(({ field }) => field ?? []);
  const has = (method: string): boolean => methods.some((each) => each.name === method);
  if (options.order && !options.eq) refuse("eq must be true if order is true", definition);
  if (options.frozen && has("__init__"))
    refuse("a frozen class with an __init__ of its own is not supported", definition);

  const code = new ClassCode(definition);
  const made: FunctionDefinition[] = [];
  const isInitialized = options.init && !has("__init__");
  const postInit = isInitialized ? methods.find((each) => each.name === "__post_init__") : undefined;
  for (const { factory } of fields)
    if (
      factory?.kind === "name" &&
      (has(factory.name) || fields.some((each) => each.isAssigned && each.name === factory.name))
    )
      refuse(`'${factory.name}' can be a member of the class here`, factory);
  if (isInitialized) made.push(...factoriesOf(module, code, fields), ...initializer(code, fields, postInit, options));
  if (options.repr && !has("__repr__")) made.push(code.text(fields.filter(({ repr }) => repr)));
  const compared = fields.filter(({ compare }) => compare);
  if (options.eq && !has("__eq__")) made.push(code.equality(compared));
  if (options.order)
    for (const method of Object.keys(ORDERS) as (keyof typeof ORDERS)[]) {
      if (has(method)) refuse(`${definition.name} has a ${method} of its own beside order=True`, definition);
      made.push(code.order(method, compared));
    }
  return {
    ...rest,
    // What the class assigns are the defaults, which `__init__` has.
    body: found.flatMap(({ statement, field }) => (field ? [] : statement)),
    fields,
    methods: [...methods.filter((each) => each !== postInit), ...made],
    data: {
      isFrozen: options.frozen,
      isOrdered: options.order,
      isInitialized,
      hashed: options.unsafe_hash || (options.eq && options.frozen) ? compared.map(({ name }) => name) : undefined,
      assigned: fields.filter(({ isAssigned }) => isAssigned).map(({ name }) => name),
    },
  };
}

/** Behind the instance: those of the fields by name only come last. */
function parametersOf(code: ClassCode, fields: readonly Field[]): readonly Parameter[] {
  const parameters = [...fields.filter((each) => !each.kw_only), ...fields.filter((each) => each.kw_only)]
    .filter(({ init }) => init)
    .map(
      (field): Parameter => ({
        name: field.name,
        annotation: field.annotation,
        standard: defaultOf(code, field),
        position: field.position,
        ...(field.factory && { isMade: true }),
        ...(field.kw_only && { only: "keyword" }),
      }),
    );
  const positional = parameters.filter(({ only }) => !only);
  const wrong = positional.find(({ standard }, index) => !standard && positional[index - 1]?.standard);
  if (wrong) refuse(`non-default argument '${wrong.name}' follows default argument`, wrong);
  return parameters;
}

function initializer(
  code: ClassCode,
  fields: readonly Field[],
  postInit: FunctionDefinition | undefined,
  { frozen }: ClassOptions,
): readonly FunctionDefinition[] {
  const parameters = parametersOf(code, fields);
  // Only `__post_init__` gives such a field its value, so its code has to be a part of `__init__`, which is known to do so.
  const open = fields.find((field) => !field.init && !defaultOf(code, field));
  if (open && !postInit) refuse(`the field '${open.name}' needs a value from __post_init__`, open);
  if (open && frozen) refuse(`the field '${open.name}' of a frozen class needs a value from __init__`, open);
  const [first, more] = postInit?.parameters ?? [];
  if (postInit && (!first || more)) refuse("__post_init__ takes the instance alone", postInit);
  if (postInit && open) requireInside(postInit, parameters);
  const self = open ? first!.name : code.self;
  const body = fields.flatMap((field): Statement[] => {
    const value = field.init ? code.name(field.name, field) : defaultOf(code, field);
    return value ? [code.assign(self, field, value)] : [];
  });
  if (postInit) body.push(...(open ? postInit.body : [code.run(self, POST_INIT, postInit)]));
  const none = { kind: "none", position: code.position } as const;
  const made = code.method("__init__", [code.instance(self), ...parameters], none, body);
  return postInit && !open ? [{ ...postInit, name: POST_INIT }, made] : [made];
}

/** The code of `definition` can stand in `__init__`, whose parameters would hide what their names mean there. */
function requireInside(definition: FunctionDefinition, parameters: readonly Parameter[]): void {
  requireTypedFunction(definition, true);
  if (definition.isGenerator) refuse("'yield' in __post_init__ is not supported", definition);
  const names = new Set(parameters.map(({ name }) => name));
  const visit = (part: unknown): void => {
    if (!part || typeof part !== "object") return;
    const { kind, name } = part as { kind?: string; name?: string };
    if (kind === "name" && names.has(name!))
      refuse(`__post_init__ needs another name for its variable '${name}', which is a field too`, part as Node);
    Object.values(part).forEach(visit);
  };
  visit(definition.body);
}

const defaultOf = (code: ClassCode, { name, factory, standard, position }: Field): Expression | undefined =>
  factory ? code.call(methodName(code.className, factoryName(name)), position) : standard;

/** A function for each `default_factory`, which a call without that argument asks. */
const factoriesOf = (module: PythonModule, code: ClassCode, fields: readonly Field[]): readonly FunctionDefinition[] =>
  fields.flatMap(({ name, factory, annotation }) =>
    factory ? [code.method(factoryName(name), [], annotation, [code.answer(callOf(module, factory))])] : [],
  );

/** What Python's own types make out of nothing. */
const NOTHING: Readonly<Record<string, (at: Node) => Expression>> = {
  list: ({ position }) => ({ kind: "list", elements: [], position }),
  tuple: ({ position }) => ({ kind: "tuple", elements: [], position }),
  dict: ({ position }) => ({ kind: "dict", entries: [], position }),
  str: ({ position }) => ({ kind: "str", value: "", position }),
  bool: ({ position }) => ({ kind: "bool", value: false, position }),
  int: ({ position }) => ({ kind: "int", value: 0, position }),
  float: ({ position }) => ({ kind: "float", value: 0, position }),
};
const CALLED: ReadonlySet<string> = new Set(["set", "frozenset"]);

/**
 * What the call of `factory` without arguments gives. Python evaluates `factory` once, so it cannot be a variable. The
 * module only knows the functions and classes above this one.
 */
function callOf(module: PythonModule, factory: Expression): Expression {
  const { position } = factory;
  if (factory.kind === "lambda" && !factory.parameters.length) return factory.body;
  if (factory.kind === "name" && !module.assigned.has(factory.name)) {
    const { name } = factory;
    const isOwn = module.isOwnFunction(name);
    if (!isOwn && Object.hasOwn(NOTHING, name)) return NOTHING[name]!(factory);
    if (isOwn || CALLED.has(name)) return { kind: "call", callee: factory, args: [], keywords: [], position };
  }
  return refuse("a default_factory has to be a function, a class or a lambda without parameters", factory);
}
