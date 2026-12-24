// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Tells apart the calls that start-up code makes of one function. A helper such as `inherits(A, B)` runs once
// for each class; joined over all its calls, it would make every class inherit from every other.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { suspends } from "../loop-counter.js";
import { isInside } from "../loop-shape.js";
import type { FunctionNode } from "./source-index.js";
import { hasOneCall, runsApart, statementAtTop } from "./start-up.js";

/** One call, and what the code inside the function means in it. */
export interface Context {
  readonly fn: FunctionNode;
  readonly copies: Map<object, object>;
  readonly call: ts.CallExpression;
  /** The statement at the top of the file that makes the call. */
  readonly statement?: ts.Node;
  /** Nothing else that the statement calls has a context, so what the function does comes in one order. */
  readonly isOrdered: boolean;
}

export class Contexts {
  #current?: Context;
  readonly #ofFunction = new Map<ts.Node, Map<ts.Node, Context>>();

  get current(): Context | undefined {
    return this.#current;
  }

  within<T>(context: Context | undefined, run: () => T): T {
    const outer = this.#current;
    this.#current = context;
    const result = run();
    this.#current = outer;
    return result;
  }

  /** The context that code at `node` belongs to; the function itself belongs to what is around it. */
  at(node: ts.Node): Context | undefined {
    const context = this.#current;
    return context && node !== context.fn && isInside(node, context.fn) ? context : undefined;
  }

  /** Stands for `item` in this context, where `node`, which it comes from, belongs to one. */
  copy<T extends object>(item: T, node: ts.Node): T | object {
    return copyIn(this.at(node), item);
  }

  /** The same for what runs `fn`, as its parameters and its result. */
  run(fn: ts.Node): object {
    return copyIn(this.#current?.fn === fn ? this.#current : this.at(fn), fn);
  }

  /** The context for a call of `fn` that `at` makes, where it gets one of its own. */
  ofCall(fn: FunctionNode, at: ts.Node): Context | undefined {
    if (suspends(fn) || !api.isCallExpression(at) || !runsOnce(at) || isInside(fn, at)) return undefined;
    if (!this.#ofFunction.has(fn)) this.#ofFunction.set(fn, new Map());
    const contexts = this.#ofFunction.get(fn)!;
    if (!contexts.has(at)) {
      const statement = statementAtTop(at);
      const isOrdered = statement !== undefined && hasOneCall(statement);
      contexts.set(at, { fn, copies: new Map(), call: at, statement, isOrdered });
    }
    return contexts.get(at);
  }

  /** The contexts of the calls that `statement`, at the top of the file, makes itself. */
  startedBy(statement: ts.Node): Context[] {
    return [...this.#ofFunction.values()].flatMap((contexts) =>
      [...contexts.values()].filter((context) => context.statement === statement),
    );
  }

  /**
   * Whether what `node` creates here is one object: it stands in no loop, and in no function that can run again.
   * `isRunOnce` tells whether the call of a context runs its function once.
   */
  isOnlyOne(node: ts.Node, isRunOnce: (context: Context) => boolean): boolean {
    const context = this.at(node);
    for (let at = node.parent; at; at = at.parent) {
      if (at === context?.fn)
        return isRunOnce(context) && this.within(undefined, () => this.isOnlyOne(context.call, isRunOnce));
      if (api.isIterationStatement(at, false) || runsApart(at)) return false;
    }
    return true;
  }

  /** What `get` gives for `node` in each context it can run in: within one that has it, only there. */
  each<T>(node: ts.Node, get: () => T): T[] {
    if (this.at(node) || (this.#current && this.#current.fn === node)) return [get()];
    const contexts: (Context | undefined)[] = [undefined];
    if (this.#ofFunction.size > 0)
      for (let outer = node; outer; outer = outer.parent)
        contexts.push(...(this.#ofFunction.get(outer)?.values() ?? []));
    return contexts.map((context) => this.within(context, get));
  }
}

function copyIn(context: Context | undefined, item: object): object {
  if (!context) return item;
  if (!context.copies.has(item)) context.copies.set(item, {});
  return context.copies.get(item)!;
}

/** Start-up code: at the top of the file or in a function that is called where it is written, and in no loop. */
function runsOnce(node: ts.Node): boolean {
  for (let at = node; at.parent; at = at.parent) {
    if (api.isIterationStatement(at, false)) return false;
    if (runsApart(at) && !isCalledInPlace(at)) return false;
  }
  return true;
}

function isCalledInPlace(fn: ts.Node): boolean {
  let callee = fn;
  while (api.isParenthesizedExpression(callee.parent)) callee = callee.parent;
  const { parent } = callee;
  if (api.isCallExpression(parent)) return parent.expression === callee;
  // `(function () { … }).call(this)`
  return (
    api.isPropertyAccessExpression(parent) && api.isCallExpression(parent.parent) && parent.parent.expression === parent
  );
}
