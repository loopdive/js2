// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Tells apart the calls that start-up code makes of one function. A helper such as `inherits(A, B)` runs once
// for each class; joined over all its calls, it would make every class inherit from every other.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { suspends } from "../loop-counter.js";
import { isInside } from "../loop-shape.js";
import { Fact, type Growth } from "./facts.js";
import type { FunctionNode } from "./source-index.js";
import { runsApart, statementAtTop, type Turn, turnOf } from "./start-up.js";

/** Code that is walked apart from its other runs, and what it means in this one. */
interface Run {
  /** The one that the code around was walked in. */
  readonly outer?: Context;
  readonly copies: Map<object, object>;
}

/** One call. */
export interface CallContext extends Run {
  readonly fn: FunctionNode;
  readonly call: Call;
  /** The statement at the top of the file that makes the call. */
  readonly statement?: ts.Node;
  /** Which of the statement's calls it is, in the order in which they run. */
  readonly turn: Turn;
}

/**
 * (#9878) One turn of a loop over names that the file spells, as in `for (const name in all)`, which is how bundlers give
 * a module its exports: `define(target, name, { get: all[name] })` pairs each name with its own function.
 */
export interface TurnContext extends Run {
  /** The body of the loop. */
  readonly fn: ts.Statement;
  readonly loop: ts.ForInOrOfStatement;
  readonly variable: ts.Symbol;
  readonly key: string;
  /** The code around walks it. */
  readonly statement?: undefined;
}

export type Context = CallContext | TurnContext;

const isTurn = (context: Context): context is TurnContext => "loop" in context;
const isCall = (context: Context): context is CallContext => !isTurn(context);

/** A call, or a `new` that makes a prototype. */
type Call = ts.CallExpression | ts.NewExpression;

export class Contexts {
  #current?: Context;
  readonly #ofFunction = new Map<ts.Node, Context[]>();
  readonly #known: Fact;
  #hasTurns = false;

  constructor(growth: Growth) {
    this.#known = new Fact(growth);
  }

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
    return outward(this.#current).find(({ fn }) => node !== fn && isInside(node, fn));
  }

  /** Stands for `item` in this context, where `node`, which it comes from, belongs to one. */
  copy<T extends object>(item: T, node: ts.Node): T | object {
    return copyIn(this.at(node), item);
  }

  /** `item` and its copies in this turn of a loop and in what is around it: what one turn does, the code around does. */
  copies<T extends object>(item: T, node: ts.Node): ReadonlySet<object> {
    const context = this.at(node);
    const around = outward(context);
    const isWhole = around.findIndex((each) => !isTurn(each));
    const runs = isWhole < 0 ? around : around.slice(0, isWhole + 1);
    return new Set([item, ...runs.map((each) => copyIn(each, item))]);
  }

  /** The same for what runs `fn`, as its parameters and its result. */
  run(fn: ts.Node): object {
    return copyIn(this.#current?.fn === fn ? this.#current : this.at(fn), fn);
  }

  /** The context for a call of `fn` that `at` makes, where it gets one of its own. */
  ofCall(fn: FunctionNode, at: ts.Node, outer?: Context): Context | undefined {
    const isOfCall = api.isCallExpression(at) || api.isNewExpression(at);
    if (suspends(fn) || !isOfCall || !runsOnce(at) || isInside(fn, at)) return undefined;
    if (!this.#ofFunction.has(fn)) this.#ofFunction.set(fn, []);
    const contexts = this.#ofFunction.get(fn)!;
    const known = contexts.find((context) => !isTurn(context) && context.call === at && context.outer === outer);
    if (known) return known;
    const statement = statementAtTop(at);
    const context = { fn, outer, copies: new Map(), call: at, statement, turn: turnOf(at, statement ?? at) };
    contexts.push(context);
    this.#known.changed();
    return context;
  }

  /** The context for the turn of `loop` in which `variable` is `key`. */
  ofTurn(loop: ts.ForInOrOfStatement, variable: ts.Symbol, key: string): TurnContext {
    const { statement: fn } = loop;
    const outer = this.at(loop);
    if (!this.#ofFunction.has(fn)) this.#ofFunction.set(fn, []);
    const contexts = this.#ofFunction.get(fn)!;
    const known = contexts.find((context) => isTurn(context) && context.key === key && context.outer === outer);
    if (known) return known as TurnContext;
    const context = { fn, outer, copies: new Map(), loop, variable, key };
    this.#hasTurns = true;
    contexts.push(context);
    this.#known.changed();
    return context;
  }

  /** The name that `variable` is in the turn that is walked. */
  keyOf(variable: ts.Symbol): string | undefined {
    return outward(this.#current)
      .filter(isTurn)
      .find((turn) => turn.variable === variable)?.key;
  }

  /** The contexts of the calls that `statement`, at the top of the file, makes itself. */
  startedBy(statement: ts.Node): CallContext[] {
    this.#known.read();
    const contexts = [...this.#ofFunction.values()].flat();
    return contexts.filter(isCall).filter((context) => context.statement === statement);
  }

  /**
   * Whether what `node` creates here is one object: it stands in no loop, and in no function that can run again.
   * `isRunOnce` tells whether the call of a context runs its function once.
   */
  isOnlyOne(node: ts.Node, isRunOnce: (context: CallContext) => boolean): boolean {
    const context = this.at(node);
    for (let at = node.parent; at; at = at.parent) {
      if (context && at === context.fn) {
        // Each name has one turn.
        if (isTurn(context)) return this.within(context.outer, () => this.isOnlyOne(context.loop, isRunOnce));
        return isRunOnce(context) && this.within(undefined, () => this.isOnlyOne(context.call, isRunOnce));
      }
      if (api.isIterationStatement(at, false) || runsApart(at)) return false;
    }
    return true;
  }

  /** What `get` gives for `node` in each context it can run in: within one that has it, only there and in its turns. */
  each<T>(node: ts.Node, get: () => T): T[] {
    const here = this.at(node) ?? (this.#current?.fn === node ? this.#current : undefined);
    if (here && !this.#hasTurns) return [get()];
    this.#known.read();
    const contexts: Context[] = [];
    if (this.#ofFunction.size > 0)
      for (let outer = node; outer; outer = outer.parent) contexts.push(...(this.#ofFunction.get(outer) ?? []));
    if (!here) return [undefined, ...contexts].map((context) => this.within(context, get));
    const turns = contexts.filter((context) => isTurn(context) && outward(context.outer).includes(here));
    return [get(), ...turns.map((turn) => this.within(turn, get))];
  }
}

/** The context and those around it. */
function outward(context: Context | undefined): Context[] {
  return context ? [context, ...outward(context.outer)] : [];
}

function copyIn(context: Context | undefined, item: object): object {
  if (!context) return item;
  if (!context.copies.has(item)) context.copies.set(item, {});
  return context.copies.get(item)!;
}

/** Start-up code: at the top of the file or in a function that is called where it is written, and in no loop. */
export function runsOnce(node: ts.Node): boolean {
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
