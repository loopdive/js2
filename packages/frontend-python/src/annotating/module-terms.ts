// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions, classes and variables of a module, with a term for each type that the inference asks for. */
import { assignedNames } from "../names.js";
import type { ClassDefinition, Definition, FunctionDefinition, Parameter, Statement } from "../syntax.js";
import type { Rules } from "./rules.js";
import { type Open, type Term, termOf } from "./terms.js";

export interface FunctionTerms {
  readonly definition: FunctionDefinition;
  readonly parameters: readonly Term[];
  /** What it returns, or what it gives if it is a generator. */
  readonly returns: Term;
}

export interface ClassTerms {
  readonly definition: ClassDefinition;
  readonly fields: ReadonlyMap<string, Term>;
  readonly methods: ReadonlyMap<string, FunctionTerms>;
}

/** The names of the module `math` and what they are called here. */
type Names = ReadonlyMap<string, string>;

export class ModuleTerms {
  readonly functions = new Map<string, FunctionTerms>();
  readonly classes = new Map<string, ClassTerms>();
  readonly variables: ReadonlyMap<string, Open>;
  /** What names from other modules stand for: `sqrt` for `math.sqrt`, `m` for `math`. */
  readonly imported: Names;

  constructor(
    statements: readonly Statement[],
    foreign: readonly Definition[],
    private readonly rules: Rules,
  ) {
    for (const definition of [...foreign, ...statements])
      if (definition.kind === "function") this.functions.set(definition.name, this.functionTerms(definition));
      else if (definition.kind === "class") this.classes.set(definition.name, this.classTerms(definition));
    this.variables = variablesOf(statements, rules);
    this.imported = new Map(statements.flatMap(importedNames));
  }

  /** The class that alone has the member `name`: only its instances can be what the member is read from. */
  classWith(name: string): string | undefined {
    const found = [...this.classes].filter(([, { fields, methods }]) => fields.has(name) || methods.has(name));
    return found.length === 1 ? found[0]![0] : undefined;
  }

  private functionTerms(definition: FunctionDefinition): FunctionTerms {
    const { returns, isGenerator } = definition;
    return {
      definition,
      parameters: definition.parameters.map(({ annotation }) => (annotation ? termOf(annotation) : this.rules.open())),
      returns: returns && !isGenerator ? termOf(returns) : this.rules.open(),
    };
  }

  private classTerms(definition: ClassDefinition): ClassTerms {
    const { fields, methods } = definition;
    const terms = new Map<string, Term>(fields.map(({ name, annotation }) => [name, termOf(annotation)]));
    for (const { parameters, body } of methods)
      for (const name of fieldsAssigned(body, parameters[0])) if (!terms.has(name)) terms.set(name, this.rules.open());
    return {
      definition,
      fields: terms,
      methods: new Map(methods.map((method) => [method.name, this.functionTerms(method)])),
    };
  }
}

export const variablesOf = (statements: readonly Statement[], rules: Rules): Map<string, Open> =>
  new Map(assignedNames(statements).locals.map((name) => [name, rules.open()]));

/** The fields that code assigns to its first parameter. */
function fieldsAssigned(code: unknown, self: Parameter | undefined): readonly string[] {
  if (typeof code !== "object" || code === null || !self) return [];
  const { kind, target } = code as Partial<Statement> & { target?: Extract<Statement, { kind: "assign" }>["target"] };
  const inside = Object.values(code).flatMap((each) => fieldsAssigned(each, self));
  const isField = kind === "assign" && target?.kind === "attribute" && target.object.kind === "name";
  return isField && target.object.name === self.name ? [target.name, ...inside] : inside;
}

function importedNames(statement: Statement): readonly (readonly [string, string])[] {
  if (statement.kind === "import") return [[statement.local ?? statement.module, statement.module]];
  if (statement.kind !== "from") return [];
  return statement.names.map(({ name, local }) => [local, `${statement.module}.${name}`]);
}
