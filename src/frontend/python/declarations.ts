// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Declarations and star imports are checked by lexical block, including dead branches. */
import { invalidDeclaration } from "./diagnostics.js";
import { endOf } from "./expressions.js";
import { eachStatement, expressionsIn, localNames } from "./names.js";
import type { Definition, Expression, Node, Statement, StatementOf } from "./syntax.js";

export const LATE_FUTURE = "from __future__ imports must occur at the beginning of the file";
type Directive = StatementOf<"global" | "nonlocal">;
type Body = readonly Statement[];
const blocks = new WeakMap<Body, ReadonlyMap<string, Directive>>();

/** The evaluator and closure analysis use the same declarations as the parser. */
export function directives(body: Body) {
  return blocks.get(body);
}

interface Block {
  readonly parent?: Block;
  readonly definition?: Definition;
  readonly body: Body;
  locals?: ReadonlySet<string>;
}

function binding(block: Block, name: string): "local" | "type" | undefined {
  for (let b: Block | undefined = block; b?.definition; b = b.parent) {
    if (b !== block) {
      if (b.definition.kind === "class") {
        if (name === "__class__") return "local";
      } else {
        if (directives(b.body)?.get(name)?.kind === "global") return undefined;
        b.locals ??= localNames(b.body);
        if (b.locals.has(name) || b.definition.parameters.some((p) => p.name === name)) return "local";
      }
    }
    if (b.definition.typeParameters?.some((p) => p.name === name)) return "type";
  }
  return undefined;
}

export function checkDirectives(body: Body, parent?: Block, definition?: Definition): void {
  const block: Block = { parent, definition, body };
  const declarations = new Map<string, Directive>();
  const children: Definition[] = [];
  let star = false;
  eachStatement(body, (stmt) => {
    if (stmt.kind === "function" || stmt.kind === "class") children.push(stmt);
    if (stmt.kind === "from" && stmt.names[0]?.name === "*") star = true;
    if (stmt.kind === "global" || stmt.kind === "nonlocal")
      for (const name of stmt.names) if (!declarations.has(name)) declarations.set(name, stmt);
  });
  if (declarations.size) blocks.set(body, declarations);
  if (declarations.size || star) validate(block, declarations);
  for (const child of children) if (child.body) checkDirectives(child.body, block, child);
}

function validate(block: Block, declarations: ReadonlyMap<string, Directive>): void {
  const { body, definition } = block;
  const parameters = new Set(definition?.kind === "function" ? definition.parameters.map((p) => p.name) : []);
  const assigned = new Set<string>();
  const used = new Set<string>();
  const annotated = new Set<string>();
  const seen = new Set<string>();
  const fail = (at: Node, message: string): never => invalidDeclaration(message, at, endOf(at)!);

  function declare(at: Directive): void {
    const { kind } = at;
    for (const name of at.names) {
      const first = declarations.get(name)!;
      if (parameters.has(name)) fail(at, `name '${name}' is parameter and ${kind}`);
      if (used.has(name)) fail(at, `name '${name}' is used prior to ${kind} declaration`);
      if (annotated.has(name)) fail(at, `annotated name '${name}' can't be ${kind}`);
      if (assigned.has(name)) fail(at, `name '${name}' is assigned to before ${kind} declaration`);
      if (first.kind !== kind) fail(first, `name '${name}' is nonlocal and global`);
      seen.add(name);
    }
  }

  function store(target: Expression): void {
    switch (target.kind) {
      case "name":
        assigned.add(target.name);
        return;
      case "list":
      case "tuple":
        target.elements.forEach(store);
        return;
      case "starred":
        store(target.value);
        return;
      default:
        visit(target);
    }
  }

  function visit(part: unknown): void {
    if (!part || typeof part !== "object") return;
    if (Array.isArray(part)) {
      part.forEach(visit);
      return;
    }
    const node = part as Statement | Expression;
    switch (node.kind) {
      case "from": {
        const alias = node.names[0];
        if (alias?.name === "*") {
          if (definition) fail(alias, "import * only allowed at module level");
          if (node.module === "__future__") fail(node, LATE_FUTURE);
        }
        return;
      }
      case "global":
      case "nonlocal":
        declare(node);
        return;
      case "name":
        used.add(node.name);
        return;
      case "class":
      case "function":
      case "lambda":
        if (node.kind !== "lambda") {
          assigned.add(node.name);
          visit(node.decorators);
        }
        if (node.kind === "class") {
          visit(node.bases);
          visit(node.classKeywords);
        } else for (const parameter of node.parameters) visit(parameter.standard);
        return;
      case "typeAlias":
        assigned.add(node.name);
        return;
      case "assign":
      case "declaration":
        if (node.annotation && node.target.kind === "name") {
          const key = node.target.name;
          if (definition && seen.has(key))
            fail(node, `annotated name '${key}' can't be ${declarations.get(key)!.kind}`);
          annotated.add(key);
        }
        store(node.target);
        if (node.kind === "assign") {
          node.also?.forEach(store);
          visit(node.value);
        }
        return;
      case "named":
      case "augmented":
        store(node.target);
        visit(node.value);
        return;
      case "delete":
        node.targets.forEach(store);
        return;
      case "for":
        store(node.target);
        visit(node.iterable);
        visit(node.body);
        visit(node.otherwise);
        return;
      case "with":
        for (const item of node.items) {
          visit(item.context);
          if (item.target) store(item.target);
        }
        visit(node.body);
        return;
      case "match":
        visit(node.subject);
        for (const arm of node.cases) {
          visit(arm.pattern);
          for (const key of arm.names) assigned.add(key);
          visit(arm.guard);
          visit(arm.body);
        }
        return;
      case "try":
        visit(node.body);
        for (const handler of node.handlers) {
          visit(handler.type);
          if (handler.name) assigned.add(handler.name);
          visit(handler.body);
        }
        visit(node.otherwise);
        visit(node.last);
        return;
      case "comprehension":
        // The outer iterable reads here. Walrus targets escape the loop scope.
        visit(node.clauses[0]?.iterable);
        for (const { target } of expressionsIn(node, "named")) assigned.add(target.name);
        return;
      default:
        for (const child of Object.values(part)) visit(child);
    }
  }
  visit(body);
  for (const [name, at] of declarations) {
    if (at.kind !== "nonlocal") continue;
    if (!definition) fail(at, "nonlocal declaration not allowed at module level");
    const found = binding(block, name);
    if (!found) fail(at, `no binding for nonlocal '${name}' found`);
    if (found === "type") fail(at, `nonlocal binding not allowed for type parameter '${name}'`);
  }
}
