// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `self.x = value` in `__init__` where `x` is a property: the code of its setter stands there instead of a call, as it
 * mostly is what gives a field its first value.
 */
import { setterOf } from "./member-names.js";
import { eachStatement, localNames, mentions, renamed } from "./names.js";
import type { Annotation, Expression, FunctionDefinition, Parameter, Statement, StatementOf } from "./syntax.js";

/** What a setter can consist of: no `return`, and nothing that binds a name in a way of its own. */
const SIMPLE: ReadonlySet<Statement["kind"]> = new Set(
  "assign augmented break continue expression for if pass raise while".split(" ") as Statement["kind"][],
);

/** `methods` with the setters that `__init__` uses as a part of it. */
export function withInitialSetters(methods: readonly FunctionDefinition[]): readonly FunctionDefinition[] {
  const initializer = methods.find(({ name }) => name === "__init__");
  const [self] = initializer?.parameters ?? [];
  if (!initializer || !self) return methods;
  const setters = new Map(methods.filter(isSimple).map((each) => [each.name, each]));
  const body = new Initializer(initializer, self.name, setters).statements(initializer.body);
  return methods.map((each) => (each === initializer ? { ...each, body } : each));
}

function isSimple({ name, body }: FunctionDefinition): boolean {
  let isSimple = name.startsWith(setterOf(""));
  eachStatement(body, ({ kind }) => (isSimple &&= SIMPLE.has(kind)));
  return isSimple;
}

class Initializer {
  private readonly own: readonly string[];
  private count = 0;

  constructor(
    { parameters, body }: FunctionDefinition,
    private readonly self: string,
    private readonly setters: ReadonlyMap<string, FunctionDefinition>,
  ) {
    this.own = [...parameters.slice(1).map(({ name }) => name), ...localNames(body)];
  }

  statements(statements: readonly Statement[]): readonly Statement[] {
    return statements.flatMap((each) => this.statement(each));
  }

  private statement(statement: Statement): readonly Statement[] {
    if (statement.kind === "if") {
      const [then, otherwise] = [this.statements(statement.then), this.statements(statement.otherwise)];
      return [{ ...statement, then, otherwise }];
    }
    return (statement.kind === "assign" && this.assigned(statement)) || [statement];
  }

  /** The code of the setter for `statement`, if that is one of a property and the code means the same here. */
  private assigned({ target, also, value, position }: StatementOf<"assign">): readonly Statement[] | undefined {
    if (also || target.kind !== "attribute") return undefined;
    const isOwn = target.object.kind === "name" && target.object.name === this.self;
    const setter = isOwn && this.setters.get(setterOf(target.name));
    if (!setter) return undefined;
    const [instance, given] = setter.parameters as [Parameter, Parameter];
    const { count } = this;
    this.count += 1;
    // No program can write these names.
    const inner = (name: string): string => `${name} in the setter of ${target.name}${count ? ` (${count + 1})` : ""}`;
    const names = new Map([given.name, ...localNames(setter.body)].map((name) => [name, inner(name)]));
    if (names.has(instance.name)) return undefined;
    if (instance.name !== this.self) {
      if (mentions(setter.body, this.self)) return undefined;
      names.set(instance.name, this.self);
    }
    const body = renamed(setter.body, names).map((each) => withType(each, inner(given.name), given.annotation));
    if ([...this.own, ...names.keys()].some((name) => mentions(body, name))) return undefined;
    const first: Expression = { kind: "name", name: inner(given.name), position: target.position };
    return [{ kind: "assign", target: first, annotation: given.annotation, value, position }, ...body];
  }
}

/** `self.x = value` of a setter with the type of its parameter `value`, as `__init__` gives a value of one type alone. */
function withType(statement: Statement, value: string, annotation: Annotation | undefined): Statement {
  if (statement.kind !== "assign" || statement.also || statement.target.kind !== "attribute") return statement;
  const isGiven = statement.value.kind === "name" && statement.value.name === value;
  return isGiven && !statement.annotation ? { ...statement, annotation } : statement;
}
