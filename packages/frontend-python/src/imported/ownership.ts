// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9872) What the functions of a module do with lists of numbers, by their text: which ones they only read while they
 * run, and which they make and keep no hold of. Such a list can cross the border without a copy, and nobody can tell.
 */
import type { PythonModule } from "../module.js";
import { assignedNames, eachStatement } from "../names.js";
import type { Expression, FunctionDefinition, Statement } from "../syntax.js";

type Code = Expression | Statement;

/** `reader`: whoever made the list may change it later. `owner`: nobody else has it. */
type Role = "reader" | "owner";

const isName = (code: Expression | undefined, name: string): boolean => code?.kind === "name" && code.name === name;

/** Functions of the language that are done with a list when they return. */
const READING = new Set(
  "all any bool float frozenset int len list max min print repr set sorted str sum tuple".split(" "),
);
/** Functions of the language whose result still reads the list. */
const LAZY = new Set("enumerate filter iter map reversed zip".split(" "));

export class ListOwnership {
  private readonly functions: ReadonlyMap<string, FunctionDefinition>;
  /** The parameters that are more than read, as `f/0`, and the functions that keep what they return, as `f`. */
  private readonly refuted = new Set<string>();

  constructor(private readonly module: PythonModule) {
    const definitions = [...module.defined].map((name) => [name, module.definition(name)!] as const);
    this.functions = new Map(
      definitions.flatMap(([name, definition]) =>
        definition.kind === "function" && !definition.foreign ? [[name, definition]] : [],
      ),
    );
    // One function hands a list to another, or on to itself: each round takes back what the last one has disproved.
    for (let before = -1; before < this.refuted.size; ) {
      before = this.refuted.size;
      for (const [name, definition] of this.functions) this.check(name, definition);
    }
  }

  /** Whether the function only reads this parameter, and nothing refers to the list once it is done. */
  borrows(name: string, index: number): boolean {
    return !this.refuted.has(`${name}/${index}`);
  }

  /** Whether the function returns a new list each time and leaves no other reference to it. */
  givesAway(name: string): boolean {
    return !this.refuted.has(name);
  }

  private check(name: string, definition: FunctionDefinition): void {
    if (definition.isGenerator) this.refuted.add(name);
    definition.parameters.forEach((parameter, index) => {
      if (definition.isGenerator || !this.isOnly("reader", parameter.name, definition.body))
        this.refuted.add(`${name}/${index}`);
    });
    eachStatement(definition.body, (statement) => {
      if (statement.kind === "return" && !this.isOwned(statement.value, definition)) this.refuted.add(name);
    });
  }

  /** Whether `value` is a new list, or a variable for nothing but new lists. */
  private isOwned(value: Expression | undefined, { parameters, body }: FunctionDefinition): boolean {
    if (value?.kind !== "name") return this.isNew(value);
    const { name } = value;
    const isLocal = assignedNames(body).locals.includes(name);
    let areNew = isLocal && !parameters.some((parameter) => parameter.name === name);
    eachStatement(body, (statement) => {
      if (statement.kind === "assign" && isName(statement.target, name)) areNew &&= this.isNew(statement.value);
    });
    return areNew && this.isOnly("owner", name, body);
  }

  private isNew(value: Expression | undefined): boolean {
    if (value?.kind === "call")
      return value.callee.kind === "name" && this.functions.has(value.callee.name) && this.givesAway(value.callee.name);
    return value?.kind === "list" || value?.kind === "arithmetic";
  }

  /** Whether each use of the list `name` in the code is one that such a `role` allows. */
  private isOnly(role: Role, name: string, code: object): boolean {
    if ("kind" in code) {
      const { kind } = code as Code;
      if (kind === "name") return !isName(code as Expression, name);
      if (kind === "global") return !(code as Statement & { kind: "global" }).names.includes(name);
    }
    if (isDeferred(code)) return !mentions(code, name);
    if (role === "reader" && storesIn(code, name)) return false;
    const allowed = this.usesIn(code as Code, name, role);
    const consumed = this.consumedIn(code as Code);
    return Object.values(code)
      .flat()
      .every(
        (part) =>
          typeof part !== "object" ||
          part === null ||
          allowed.includes(part) ||
          (consumed.includes(part as Expression)
            ? this.isConsumed(role, name, part as Expression)
            : this.isOnly(role, name, part as object)),
      );
  }

  /** Whether an iterator that is used up on the spot, or any other code, uses the list `name` in such a `role`. */
  private isConsumed(role: Role, name: string, code: Expression): boolean {
    if (code.kind !== "call" || !this.isOfLanguage(code.callee, LAZY)) return this.isOnly(role, name, code);
    return [...code.args, ...code.keywords.map(({ value }) => value)].every(
      (argument) => isName(argument, name) || this.isConsumed(role, name, argument),
    );
  }

  /** The parts of `code` that are iterators nobody has any more once it is done. */
  private consumedIn(code: Code): readonly Expression[] {
    if (code.kind === "for") return [code.iterable];
    return code.kind === "call" && this.isOfLanguage(code.callee, READING) ? code.args : [];
  }

  private isOfLanguage(callee: Expression, names: ReadonlySet<string>): boolean {
    return callee.kind === "name" && names.has(callee.name) && !this.module.definition(callee.name);
  }

  /** Whether a call only reads its argument with this index. */
  private isRead(callee: Expression, index: number): boolean {
    if (callee.kind !== "name") return false;
    return this.functions.has(callee.name) ? this.borrows(callee.name, index) : this.isOfLanguage(callee, READING);
  }

  /** The parts of `code` that may be the list itself. */
  private usesIn(code: Code, name: string, role: Role): readonly unknown[] {
    const list = (...parts: readonly (Expression | undefined)[]) => parts.filter((part) => isName(part, name));
    switch (code.kind) {
      case "index":
        return list(code.object);
      case "for":
        return list(code.iterable);
      case "if":
      case "while":
      case "conditional":
        return list(code.condition);
      case "not":
        return list(code.operand);
      case "format":
        return list(...code.parts);
      case "call":
        return code.args.filter((argument, index) => isName(argument, name) && this.isRead(code.callee, index));
      case "assign":
        return role === "owner" ? list(code.target) : [];
      case "return":
        return role === "owner" ? list(code.value) : [];
      case "attribute":
        return role === "owner" && (code.name === "append" || code.name === "pop") ? list(code.object) : [];
      default:
        return [];
    }
  }
}

/** Whether the statement gives an element of the list `name` another value, or takes it away. */
function storesIn(code: object, name: string): boolean {
  const { target, also, targets } = code as {
    readonly target?: Expression;
    readonly also?: readonly Expression[];
    readonly targets?: readonly Expression[];
  };
  const isStored = (place: Expression | undefined): boolean =>
    place?.kind === "index"
      ? isName(place.object, name)
      : place?.kind === "tuple" || place?.kind === "list"
        ? place.elements.some(isStored)
        : place?.kind === "starred" && isStored(place.value);
  return [target, ...(also ?? []), ...(targets ?? [])].some(isStored);
}

/** Whether the code runs later, when what it reads may have changed. */
function isDeferred(code: object): boolean {
  const { kind, result } = code as { readonly kind?: string; readonly result?: string };
  return kind === "lambda" || kind === "function" || (kind === "comprehension" && result === "generator");
}

const mentions = (code: unknown, name: string): boolean =>
  typeof code === "object" &&
  code !== null &&
  (isName(code as Expression, name) || Object.values(code).some((part) => mentions(part, name)));
