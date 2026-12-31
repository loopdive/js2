// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `@dataclass`: the class with the methods that Python writes for it, as a program could declare it itself. */
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { DATACLASSES_MODULE } from "./library.js";
import type { PythonModule } from "./module.js";
import type {
  Annotation,
  ClassDefinition,
  Declaration,
  Expression,
  ExpressionOf,
  FunctionDefinition,
  Node,
  Parameter,
  Statement,
} from "./syntax.js";

const CLASS_OPTIONS = {
  init: true,
  repr: true,
  eq: true,
  order: false,
  unsafe_hash: false,
  frozen: false,
  match_args: true,
  kw_only: false,
  slots: false,
};
type ClassOptions = typeof CLASS_OPTIONS;

interface Field extends Declaration {
  /** `field(…)`, or `declaration = value` with a value alone. */
  readonly standard: Expression | undefined;
  readonly factory: Expression | undefined;
  readonly init: boolean;
  readonly repr: boolean;
  readonly compare: boolean;
  readonly hash: boolean;
  readonly kw_only: boolean;
}

const ORDERS = { __lt__: "<", __le__: "<=", __gt__: ">", __ge__: ">=" } as const;

/** No program can write these names, and no other language sees them, since they start with `_`. */
const POST_INIT = "_<post init>";
const factoryName = (field: string): string => `_<new ${field}>`;

/** What `expression` calls in Python's module `dataclasses`, by its name there. */
function inDataclasses(module: PythonModule, expression: Expression): string | undefined {
  if (expression.kind === "name") {
    const found = module.generic(expression.name);
    return found?.module.name === DATACLASSES_MODULE ? found.definition.name : undefined;
  }
  if (expression.kind !== "attribute" || expression.object.kind !== "name") return undefined;
  return module.imports.get(expression.object.name) === DATACLASSES_MODULE ? expression.name : undefined;
}

/** The class that `definition` stands for: itself without the decorator `@dataclass`. */
export function withoutDecorator(module: PythonModule, definition: ClassDefinition): ClassDefinition {
  const [decorator, ...others] = definition.decorators ?? [];
  if (!decorator || others.length) return definition;
  const call = decorator.kind === "call" ? decorator : undefined;
  if (inDataclasses(module, call?.callee ?? decorator) !== "dataclass") return definition;
  return derived(definition, () => dataclassOf(module, definition, optionsOf(call, CLASS_OPTIONS)));
}

/** The truth values that `call` gives by name; what else it gives is in `others`. */
function optionsOf<T extends Readonly<Record<string, boolean>>>(
  call: ExpressionOf<"call"> | undefined,
  standard: T,
  others?: Map<string, Expression>,
): T {
  const options: Record<string, boolean> = { ...standard };
  if (call?.args.length) refuse("only arguments by name are supported here", call.args[0]!);
  for (const { name, value } of call?.keywords ?? []) {
    if (name !== undefined && Object.hasOwn(standard, name)) {
      if (value.kind !== "bool") refuse(`'${name}' has to be True or False here`, value);
      options[name] = value.value;
    } else if (name !== undefined && others && ["default", "default_factory"].includes(name)) others.set(name, value);
    else refuse(`the argument '${name ?? "**"}' is not supported here`, value);
  }
  return options as T;
}

function fieldOf(module: PythonModule, statement: Statement, isKeyword: boolean): Field | undefined {
  if (statement.kind !== "declaration" && statement.kind !== "assign") return undefined;
  const { target, annotation, position } = statement;
  if (target.kind !== "name" || !annotation) return undefined;
  const value = statement.kind === "assign" ? statement.value : undefined;
  const call = value?.kind === "call" && inDataclasses(module, value.callee) === "field" ? value : undefined;
  const given = new Map<string, Expression>();
  const options = optionsOf(call, { init: true, repr: true, compare: true, kw_only: isKeyword }, given);
  if (given.size === 2) refuse("a field has a default or a default_factory, not both", value!);
  return {
    name: target.name,
    annotation,
    position,
    standard: call ? given.get("default") : value,
    factory: given.get("default_factory"),
    ...options,
    hash: options.compare,
  };
}

function dataclassOf(module: PythonModule, definition: ClassDefinition, options: ClassOptions): ClassDefinition {
  const { name, position, methods, decorators: _, ...rest } = definition;
  const body = definition.body ?? [];
  const fields = body.flatMap((statement) => fieldOf(module, statement, options.kw_only) ?? []);
  const has = (method: string): boolean => methods.some((each) => each.name === method);
  if (options.order && !options.eq) refuse("eq must be true if order is true", definition);
  if (options.frozen && has("__init__"))
    refuse("a frozen class with an __init__ of its own is not supported", definition);

  const own: Annotation = { kind: "quoted", type: { kind: "name", name, position }, position };
  const code = new Code(definition, own);
  const made: FunctionDefinition[] = [];
  const isInitialized = options.init && !has("__init__");
  const postInit = isInitialized ? methods.find((each) => each.name === "__post_init__") : undefined;
  if (isInitialized) made.push(...initializer(code, fields, postInit, options.frozen));
  if (options.repr && !has("__repr__")) made.push(code.text(fields.filter(({ repr }) => repr)));
  const compared = fields.filter(({ compare }) => compare);
  if (options.eq && !has("__eq__")) made.push(code.equality(compared));
  if (options.order)
    for (const [method, operator] of Object.entries(ORDERS)) {
      if (has(method)) refuse(`${name} has a ${method} of its own beside order=True`, definition);
      made.push(code.order(method, operator, compared));
    }
  return {
    ...rest,
    name,
    position,
    // What the class assigns are the defaults, which `__init__` has.
    body: body.filter((statement) => !fieldOf(module, statement, false)),
    fields,
    methods: [...methods.filter((each) => each !== postInit), ...made],
    data: {
      isFrozen: options.frozen,
      isOrdered: options.order,
      isInitialized,
      hashed:
        options.unsafe_hash || (options.eq && options.frozen && !has("__eq__"))
          ? fields.filter(({ hash }) => hash).map((each) => each.name)
          : undefined,
    },
  };
}

/** `__init__` and the functions that it needs. */
function initializer(
  code: Code,
  fields: readonly Field[],
  postInit: FunctionDefinition | undefined,
  isFrozen: boolean,
): readonly FunctionDefinition[] {
  const factories = fields.flatMap(({ name, factory, annotation }) =>
    factory ? [code.method(factoryName(name), [], annotation, [code.answer(callOf(factory))])] : [],
  );
  const defaultOf = ({ name, factory, standard, position }: Field): Expression | undefined =>
    factory ? code.call(`${code.className}.${factoryName(name)}`, position) : standard;
  const ordered = [...fields.filter((each) => !each.kw_only), ...fields.filter((each) => each.kw_only)];
  const parameters = ordered
    .filter(({ init }) => init)
    .map(
      (field): Parameter => ({
        name: field.name,
        annotation: field.annotation,
        standard: defaultOf(field),
        position: field.position,
        ...(field.factory && { isMade: true }),
        ...(field.kw_only && { only: "keyword" }),
      }),
    );
  const positional = parameters.filter(({ only }) => !only);
  const wrong = positional.find(({ standard }, index) => !standard && positional[index - 1]?.standard);
  if (wrong) refuse(`non-default argument '${wrong.name}' follows default argument`, wrong);

  // Only `__post_init__` gives such a field its value, so its code has to be a part of `__init__`, which is known to do so.
  const open = fields.find((field) => !field.init && !defaultOf(field));
  if (open && !postInit) refuse(`the field '${open.name}' needs a value from __post_init__`, open);
  const [first] = postInit?.parameters ?? [];
  if (postInit && (!first || postInit.parameters.length > 1))
    refuse("__post_init__ takes the instance alone", postInit);
  const isInside = postInit !== undefined && open !== undefined;
  if (isInside) requireOwnNames(postInit, parameters);
  if (isInside && isFrozen) refuse("a field of a frozen class needs a value from __init__", postInit);
  const self = isInside ? first!.name : code.self;
  const body = fields.flatMap((field): Statement[] => {
    const value = field.init ? code.name(field.name, field) : defaultOf(field);
    return value ? [code.assign(self, field, value)] : [];
  });
  if (isInside) body.push(...postInit.body);
  else if (postInit) body.push(code.run(self, POST_INIT, postInit));
  const none: Annotation = { kind: "none", position: code.position };
  const made = code.method("__init__", [code.instance(self), ...parameters], none, body);
  return [...factories, ...(postInit && !isInside ? [{ ...postInit, name: POST_INIT }] : []), made];
}

/** In the code of `definition`, a parameter of `__init__` would hide what the name means there. */
function requireOwnNames({ body }: FunctionDefinition, parameters: readonly Parameter[]): void {
  const names = new Set(parameters.map(({ name }) => name));
  const visit = (part: unknown): void => {
    if (!part || typeof part !== "object") return;
    const { kind, name } = part as { kind?: string; name?: string };
    if (kind === "name" && names.has(name!))
      refuse(`__post_init__ needs another name for its variable '${name}', which is a field too`, part as Node);
    Object.values(part).forEach(visit);
  };
  visit(body);
}

/** What the call of `factory` without arguments gives. */
function callOf(factory: Expression): Expression {
  const { position } = factory;
  if (factory.kind === "lambda" && !factory.parameters.length) return factory.body;
  // A literal takes the type of the field.
  if (factory.kind === "name" && factory.name === "list") return { kind: "list", elements: [], position };
  if (factory.kind === "name" && factory.name === "dict") return { kind: "dict", entries: [], position };
  return { kind: "call", callee: factory, args: [], keywords: [], position };
}

/** The syntax of the methods of one class. */
class Code {
  readonly className: string;
  readonly position: Node["position"];
  /** A field can have the name `self`. */
  readonly self = "<self>";

  constructor(
    definition: ClassDefinition,
    private readonly own: Annotation,
  ) {
    this.className = definition.name;
    this.position = definition.position;
  }

  name(name: string, { position }: Node = this): ExpressionOf<"name"> {
    return { kind: "name", name, position };
  }

  call(name: string, position = this.position): ExpressionOf<"call"> {
    return { kind: "call", callee: this.name(name, { position }), args: [], keywords: [], position };
  }

  private field(object: string, { name, position }: Declaration): Expression {
    return { kind: "attribute", object: this.name(object), name, position };
  }

  private truth(value: boolean): Expression {
    return { kind: "bool", value, position: this.position };
  }

  private type(name: string): Annotation {
    return { kind: "name", name, position: this.position };
  }

  instance(name = this.self): Parameter {
    return { name, annotation: this.own, standard: undefined, position: this.position };
  }

  answer(value: Expression): Statement {
    return { kind: "return", value, position: value.position };
  }

  assign(self: string, field: Declaration, value: Expression): Statement {
    const { position } = field;
    return { kind: "assign", target: this.field(self, field), annotation: undefined, value, position };
  }

  run(self: string, method: string, { position }: Node): Statement {
    const callee: Expression = { kind: "attribute", object: this.name(self), name: method, position };
    return { kind: "expression", value: { kind: "call", callee, args: [], keywords: [], position }, position };
  }

  method(
    name: string,
    parameters: readonly Parameter[],
    returns: Annotation,
    body: readonly Statement[],
  ): FunctionDefinition {
    return { kind: "function", name, parameters, returns, body, position: this.position };
  }

  text(fields: readonly Declaration[]): FunctionDefinition {
    const { position } = this;
    const constant = (value: string): Expression => ({ kind: "str", value, position });
    const parts = fields.flatMap((field, index): Expression[] => [
      constant(`${index ? ", " : ""}${field.name}=`),
      {
        kind: "formatted",
        value: this.field(this.self, field),
        conversion: "r",
        spec: { kind: "format", parts: [], position },
        position,
      },
    ]);
    const value: Expression = {
      kind: "format",
      parts: [constant(`${this.className}(`), ...parts, constant(")")],
      position,
    };
    return this.method("__repr__", [this.instance()], this.type("str"), [this.answer(value)]);
  }

  equality(fields: readonly Declaration[]): FunctionDefinition {
    const { position } = this;
    const other = "other";
    const is = (value: Expression): Expression => ({
      kind: "comparison",
      operands: [this.name(other), value],
      operators: ["is"],
      position,
    });
    const when = (condition: Expression, answer: boolean): Statement => ({
      kind: "if",
      condition,
      then: [this.answer(this.truth(answer))],
      otherwise: [],
      position,
    });
    const same = fields
      .map(
        (field): Expression => ({
          kind: "comparison",
          operands: [this.field(this.self, field), this.field(other, field)],
          operators: ["=="],
          position,
        }),
      )
      .reduce<Expression | undefined>(
        (left, right) => (left ? { kind: "and", left, right, position } : right),
        undefined,
      );
    return this.comparison("__eq__", other, [
      when(is(this.name(this.self)), true),
      when(is({ kind: "none", position }), false),
      this.answer(same ?? this.truth(true)),
    ]);
  }

  order(method: string, operator: (typeof ORDERS)[keyof typeof ORDERS], fields: readonly Declaration[]) {
    const { position } = this;
    const other = "other";
    const all = (object: string): Expression => ({
      kind: "tuple",
      elements: fields.map((field) => this.field(object, field)),
      position,
    });
    const value: Expression = fields.length
      ? { kind: "comparison", operands: [all(this.self), all(other)], operators: [operator], position }
      : this.truth(operator.length === 2);
    return this.comparison(method, other, [this.answer(value)]);
  }

  private comparison(name: string, other: string, body: readonly Statement[]): FunctionDefinition {
    return this.method(name, [this.instance(), this.instance(other)], this.type("bool"), body);
  }
}
