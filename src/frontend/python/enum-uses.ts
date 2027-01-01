// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What stands for the uses of an `Enum` as a class: its members, the list of them, and the functions that search it. */
import { refuse } from "./diagnostics.js";
import type { Enumeration } from "./enum-members.js";
import { namesIn } from "./names.js";
import type { Expression, ExpressionOf, Handler, ImportedNames, Node } from "./syntax.js";

/** No program can write these names. */
export const memberName = (type: string, member: string): string => `${type}.${member}`;
export const listName = (type: string): string => `all of ${type}`;
export const findName = (type: string): string => `${type} by value`;
export const lookUpName = (type: string): string => `${type} by name`;

/** The functions that take the members of a class one after the other. */
const TAKING_ALL: ReadonlySet<string> = new Set(
  "all any Counter deque enumerate filter frozenset iter len list map max min reversed set sorted sum tuple zip".split(
    " ",
  ),
);

/** The same for methods of texts and lists. */
const METHODS_TAKING_ALL: ReadonlySet<string> = new Set(["extend", "join"]);

/** What in the syntax gives a name a meaning: targets, parameters, definitions, `except … as` and imports. */
interface Bindings {
  readonly kind?: string;
  readonly name?: unknown;
  readonly target?: Expression;
  readonly targets?: readonly Expression[];
  readonly also?: readonly Expression[];
  readonly handlers?: readonly Handler[];
  readonly names?: ImportedNames["names"];
}

/** The code of the program, in which the names of enums get another meaning. */
export class Uses {
  constructor(private readonly enums: ReadonlyMap<string, Enumeration>) {}

  in<T>(part: T): T {
    return this.changed(part) as T;
  }

  private changed(part: unknown): unknown {
    if (Array.isArray(part)) return part.map((each) => this.changed(each));
    if (typeof part !== "object" || part === null) return part;
    this.checkNames(part);
    const node = part as Expression;
    const other = this.expression(node);
    if (other) return other;
    const inside = Object.fromEntries(Object.entries(part).map(([key, value]) => [key, this.changed(value)]));
    // All that iterates over something but calls.
    if ("iterable" in part) inside.iterable = this.asList(part.iterable as Expression);
    return inside;
  }

  private named(expression: Expression | undefined): Enumeration | undefined {
    return expression?.kind === "name" ? this.enums.get(expression.name) : undefined;
  }

  private asList(expression: Expression): Expression {
    const found = this.named(expression);
    return found
      ? { kind: "name", name: listName(found.definition.name), position: expression.position }
      : this.in(expression);
  }

  /** What stands for `node`, if that uses the name of an enum in a way of its own. */
  private expression(node: Expression): Expression | undefined {
    const { position } = node;
    const call = (name: string, args: readonly Expression[]): Expression => ({
      kind: "call",
      callee: { kind: "name", name, position },
      args: this.in(args),
      keywords: [],
      position,
    });
    switch (node.kind) {
      case "attribute": {
        const found = this.named(node.object);
        const member = found?.members.get(node.name);
        const isStatic = found?.definition.methods.some((each) => each.isStatic && each.name === node.name);
        if (found && !member && !isStatic)
          refuse(`${found.definition.name}.${node.name} is not supported: it is no member`, node);
        return member && { kind: "name", name: memberName(found!.definition.name, member.owner), position };
      }
      case "index": {
        const found = this.named(node.object);
        return found && call(lookUpName(found.definition.name), [node.index]);
      }
      case "comparison": {
        const isInside = (index: number): boolean => ["in", "not in"].includes(node.operators[index - 1] ?? "");
        const operands = node.operands.map((each, index) => (isInside(index) ? this.asList(each) : this.in(each)));
        return { ...node, operands };
      }
      case "call":
        return this.call(node, call);
      default:
        return undefined;
    }
  }

  private call(
    node: ExpressionOf<"call">,
    call: (name: string, args: readonly Expression[]) => Expression,
  ): Expression | undefined {
    const { callee, args, keywords } = node;
    const found = this.named(callee);
    if (found) {
      if (args.length !== 1 || keywords.length)
        refuse(`${found.definition.name}() takes the value of a member alone`, node);
      return call(findName(found.definition.name), args);
    }
    const takesAll =
      (callee.kind === "name" && TAKING_ALL.has(callee.name)) ||
      (callee.kind === "attribute" && METHODS_TAKING_ALL.has(callee.name));
    return takesAll
      ? { ...node, callee: this.in(callee), args: args.map((each) => this.asList(each)), keywords: this.in(keywords) }
      : undefined;
  }

  /** The name of an enum has no other meaning anywhere, and nothing changes its members. */
  private checkNames(part: Bindings): void {
    const taken = [part.target, part.targets, part.also].flat().filter((each) => each !== undefined);
    for (const each of taken) {
      if (each.kind === "attribute" && this.named(each.object)) refuse("an enum cannot be changed", each);
      for (const name of namesIn(each)) this.requireFree(name, each);
    }
    const isBinding = "standard" in part || part.kind === "function" || part.kind === "class";
    if (isBinding) this.requireFree(part.name as string, part as Node);
    for (const { name, position } of part.handlers ?? []) if (name) this.requireFree(name, { position });
    for (const { local, position } of (part.kind === "from" && part.names) || []) this.requireFree(local, { position });
  }

  private requireFree(name: string, at: Node): void {
    if (this.enums.has(name)) refuse(`'${name}' is an enum and a variable`, at);
  }
}
