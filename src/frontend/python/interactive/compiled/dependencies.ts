// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions and classes that code gets to from here on, and what has to stay as it is for that to be right. */
import type { FileScope } from "../../staged/scope.js";
import type { Cells, ClassObject, FunctionObject, Value } from "../../staged/values.js";
import type { ClassDefinition, FunctionDefinition, Statement } from "../../syntax.js";
import { nodesOf, usedNames } from "./names.js";
import { Unfit } from "./unfit.js";

/** What a compiled program would do beside its results. */
const EFFECTS: ReadonlySet<string> = new Set(["print", "input", "open"]);

/** `cells` have `value` under `name`, or nothing. */
interface Fact {
  readonly cells: Cells;
  readonly name: string;
  readonly value: Value | undefined;
}

export class Dependencies {
  readonly functions = new Map<string, FunctionDefinition>();
  readonly classes = new Map<string, ClassObject>();
  /** The variables of the file that functions use, which therefore have to be variables of the module. */
  readonly shared = new Set<string>();
  readonly imports = new Map<string, Statement>();
  private readonly facts: Fact[] = [];
  private readonly attributes = new Set<string>();
  private readonly methods = new Set<FunctionDefinition>();
  private unused: FunctionObject[] = [];

  constructor(private readonly file: FileScope) {}

  /** Whether nothing has changed that this code relies on. */
  get holds(): boolean {
    return this.facts.every(({ cells, name, value }) => cells.peek(name) === value);
  }

  /** `names` are used by code outside of functions. Answers those that are variables of the file. */
  add(names: Iterable<string>): readonly string[] {
    return [...names].filter((name) => this.meaningOf(name) === "variable");
  }

  addFunction({ definition, scope, cells, parameters, facts, name }: FunctionObject): FunctionDefinition {
    if (!("kind" in definition) || definition.kind !== "function") throw new Unfit(`'${name}' is a lambda`);
    if (scope !== this.file) throw new Unfit(`'${name}' belongs to another function or file`);
    if (cells.size) throw new Unfit(`'${name}' has attributes`);
    if (facts.isGenerator) throw new Unfit(`'${name}' is a generator`);
    this.addBody(definition, new Set([...facts.locals, ...parameters.map((each) => each.name)]));
    return definition;
  }

  addClass(type: ClassObject): void {
    const known = this.classes.get(type.name);
    if (known === type) return;
    const { definition, cells } = type;
    if (known || this.functions.has(type.name)) throw new Unfit(`there are two with the name '${type.name}'`);
    if (!definition || type.isFromLibrary || type.metaclass) throw new Unfit(`the class '${type.name}'`);
    this.classes.set(type.name, type);
    for (const [name, value] of cells) this.facts.push({ cells, name, value: value as Value });
    for (const method of definition.methods) {
      const member = cells.peek(method.name);
      if (member?.kind !== "function" || member.definition !== method)
        throw new Unfit(`'${type.name}.${method.name}' is not what the class defines`);
      // Python calls the others with such names by itself.
      if (this.isUsed(method.name) || (method.name.startsWith("__") && method.name !== "__init__"))
        this.addMethod(member);
      else this.unused.push(member);
    }
  }

  /** The methods of `type` that the code can call: it mentions their names, or a class for `__init__`. */
  methodsOf({ definition }: ClassObject): readonly FunctionDefinition[] {
    return definition!.methods.filter((method) => this.methods.has(method));
  }

  private isUsed(name: string): boolean {
    return this.attributes.has(name);
  }

  private addMethod(method: FunctionObject): void {
    this.methods.add(this.addFunction(method));
  }

  /** `code` can call methods with the names that it takes from objects. */
  useAttributes(code: unknown): void {
    for (const { name } of nodesOf(code, "attribute")) this.useAttribute(name);
  }

  useAttribute(name: string): void {
    if (this.attributes.has(name)) return;
    this.attributes.add(name);
    const used = this.unused.filter((each) => each.name === name);
    this.unused = this.unused.filter((each) => each.name !== name);
    used.forEach((each) => this.addMethod(each));
  }

  private addBody({ body, parameters }: FunctionDefinition, locals: ReadonlySet<string>): void {
    if (nodesOf(body, "function", "class", "nonlocal", "import", "from").length)
      throw new Unfit("a definition or an import in a function");
    const inside = [body, parameters.map(({ standard }) => standard)];
    this.useAttributes(body);
    const names = new Set([...usedNames(inside), ...nodesOf(body, "global").flatMap((each) => each.names)]);
    for (const name of names) if (!locals.has(name) && this.meaningOf(name) === "variable") this.shared.add(name);
  }

  /** What `name` is in the file; what the code needs for it becomes a part of the program. */
  private meaningOf(name: string): "variable" | "definition" {
    const { cells } = this.file;
    const value = cells.peek(name) as Value | undefined;
    if (value && !DEFINED.has(value.kind)) return "variable";
    if (value?.kind === "class") this.useAttribute("__init__");
    if (this.functions.has(name) || this.classes.has(name) || this.imports.has(name)) return "definition";
    if (EFFECTS.has(name)) throw new Unfit(`'${name}' does something outside`);
    this.facts.push({ cells, name, value });
    if (value?.kind === "function") {
      if (value.name !== name) throw new Unfit(`'${name}' is another name of '${value.name}'`);
      // Before its code, which can call it.
      this.functions.set(name, value.definition as FunctionDefinition);
      this.addFunction(value);
    } else if (value?.kind === "class") {
      if (value.name !== name) throw new Unfit(`'${name}' is another name of '${value.name}'`);
      this.addClass(value);
    } else if (value?.kind === "module") {
      if (value.name !== "math" || value.origin !== "library") throw new Unfit(`the module '${value.name}'`);
      this.imports.set(name, { kind: "import", module: "math", local: name, position: START });
    } else if (value) throw new Unfit(`'${name}' is a value of type ${value.kind}`);
    return "definition";
  }
}

const START = { line: 1, column: 1 };
const DEFINED: ReadonlySet<Value["kind"]> = new Set<Value["kind"]>(["function", "class", "module", "builtin"]);

/** The functions of `code` that can call themselves, by way of others too; a method counts under its own name. */
export function recursive(functions: ReadonlyMap<string, FunctionDefinition>, classes: readonly ClassDefinition[]) {
  const all = [...functions.values(), ...classes.flatMap(({ methods }) => methods)];
  const calls = new Map<string, Set<string>>();
  for (const { name, body } of all) {
    const own = calls.get(name) ?? new Set<string>();
    for (const each of usedNames(body)) own.add(each);
    for (const each of nodesOf(body, "attribute")) own.add(each.name);
    calls.set(name, own);
  }
  for (const { name, methods } of classes)
    if (methods.some((method) => method.name === "__init__")) calls.set(name, new Set(["__init__"]));
  return new Set([...calls.keys()].filter((name) => reaches(calls, name)));
}

function reaches(calls: ReadonlyMap<string, ReadonlySet<string>>, name: string): boolean {
  const seen = new Set<string>(calls.get(name));
  for (const next of seen) for (const each of calls.get(next) ?? []) seen.add(each);
  return seen.has(name);
}
