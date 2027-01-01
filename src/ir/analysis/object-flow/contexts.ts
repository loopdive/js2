// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Tells apart the calls that start-up code makes of one function. A helper such as `inherits(A, B)` runs once
// for each class; joined over all its calls, it would make every class inherit from every other.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { outermostParenthesized } from "../../../shared/binding-writes.js";
import { suspends } from "../loop-counter.js";
import { isInside } from "../loop-shape.js";
import { Fact, type Growth } from "./facts.js";
import type { AbstractObject, Key } from "./objects.js";
import type { FunctionNode } from "./source-index.js";
import { callInPlace, codeAround, runsApart, statementAtTop, type Turn, turnOf } from "./start-up.js";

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
  /** The body of the loop, which runs as the body of a call does, but for the `var`s in it. */
  readonly fn: ts.Statement;
  readonly loop: ts.ForInOrOfStatement;
  readonly variable: ts.Symbol;
  readonly key: Key;
  /** The code around walks it. */
  readonly statement?: undefined;
}

/** (#10944) All calls that a method gets on the objects that one `new` makes, or a function from such a method. */
export interface ReceiverContext extends Run {
  /** Or the class, for the fields that it gives the object. */
  readonly fn: FunctionNode | ts.ClassLikeDeclaration;
  readonly receiver: AbstractObject;
  readonly statement?: undefined;
}

export type Context = CallContext | TurnContext | ReceiverContext;

/** What runs once at most. */
export interface Runs {
  /** Whether the call of the context does so with its function. */
  isRunOnce(context: CallContext): boolean;
  /** (#10771) Whether `code` does, whatever calls it. */
  isCodeRunOnce(code: ts.Node): boolean;
}

/** Of how many turns of one loop, over all calls around it, the analysis keeps apart what they do. */
const MOST_TURNS = 2_000;

const isTurn = (context: Context): context is TurnContext => "loop" in context;
const isCall = (context: Context): context is CallContext => "call" in context;
export const isOfReceiver = (context: Context): context is ReceiverContext => "receiver" in context;

/** A call, or a `new` that makes a prototype. */
type Call = ts.CallExpression | ts.NewExpression;

export class Contexts {
  #current?: Context;
  readonly #ofFunction = new Map<ts.Node, Context[]>();
  /** The same, by what is around it and by the call or the name that makes it one. */
  readonly #found = new Map<Context | undefined, Map<ts.Node, Map<Call | Key | AbstractObject, Context>>>();
  readonly #known: Fact;
  #hasParts = false;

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

  /** The context that code at `node` belongs to; a function itself belongs to what is around it. */
  at(node: ts.Node): Context | undefined {
    return outward(this.#current).find((each) => isInside(node, each.fn) && (isTurn(each) || node !== each.fn));
  }

  /** Stands for `item` in this context, where `node`, which it comes from, belongs to one. */
  copy<T extends object>(item: T, node: ts.Node): T | object {
    return copyIn(this.at(node), item);
  }

  /** The same for a variable: a `var` in a loop, or a function there, is one for all turns. */
  copyOfVariable(variable: object, declaration: ts.Declaration): object {
    const isOfTurn = isBlockScoped(declaration);
    const code = isOfTurn ? undefined : codeAround(declaration);
    const holder = outward(this.at(declaration)).find(
      (each) => !isTurn(each) || isOfTurn || codeAround(each.loop) !== code,
    );
    return copyIn(holder, variable);
  }

  /** `item` and its copies in this part of what the code does and in the code around, which does what each part does. */
  copies<T extends object>(item: T, node: ts.Node): ReadonlySet<object> {
    const copies = new Set<object>([item]);
    for (const context of outward(this.at(node))) {
      copies.add(copyIn(context, item));
      if (isCall(context)) break;
    }
    return copies;
  }

  /** The same for what runs `fn`, as its parameters and its result. */
  run(fn: ts.Node): object {
    return copyIn(this.#current?.fn === fn ? this.#current : this.at(fn), fn);
  }

  /** The context for a call of `fn` that `at` makes, where it gets one of its own. */
  ofCall(fn: FunctionNode, at: ts.Node, outer?: Context): Context | undefined {
    const isOfCall = api.isCallExpression(at) || api.isNewExpression(at);
    if (suspends(fn) || !isOfCall || !runsOnce(at) || isInside(fn, at)) return undefined;
    const found = this.#foundIn(outer, fn);
    const known = found.get(at);
    if (known) return known;
    const statement = statementAtTop(at);
    const turn = turnOf(at, statement ?? at);
    return this.#add(found, at, { fn, outer, copies: new Map(), call: at, statement, turn });
  }

  /** The context for the turn of `loop` in which `variable` is `key`; undefined where there are too many, as in the turns of another. */
  ofTurn(loop: ts.ForInOrOfStatement, variable: ts.Symbol, key: Key): Context | undefined {
    const { statement: fn } = loop;
    const outer = this.at(loop);
    const found = this.#foundIn(outer, fn);
    const known = found.get(key);
    const isTooMany = (this.#ofFunction.get(fn)?.length ?? 0) >= MOST_TURNS || outward(outer).some(isTurn);
    if (known || isTooMany) return known;
    this.#hasParts = true;
    return this.#add(found, key, { fn, outer, copies: new Map(), loop, variable, key });
  }

  /** (#10944) The context for the calls of `fn` on `receiver`. */
  ofReceiver(fn: ReceiverContext["fn"], receiver: AbstractObject, outer: Context | undefined): Context {
    const found = this.#foundIn(outer, fn);
    this.#hasParts = true;
    return found.get(receiver) ?? this.#add(found, receiver, { fn, outer, copies: new Map(), receiver });
  }

  /** (#10944) The context that stands for `other`, one of another analysis of the program, without those of receivers. */
  like(other: Context | undefined): Context | undefined | "none" {
    if (!other) return undefined;
    const outer = this.like(other.outer);
    if (outer === "none" || isOfReceiver(other)) return outer;
    return this.#foundIn(outer, other.fn).get(isTurn(other) ? other.key : other.call) ?? "none";
  }

  #foundIn(outer: Context | undefined, fn: ts.Node): Map<Call | Key | AbstractObject, Context> {
    return entry(
      entry(this.#found, outer, () => new Map()),
      fn,
      () => new Map(),
    );
  }

  #add(found: Map<Call | Key | AbstractObject, Context>, by: Call | Key | AbstractObject, context: Context): Context {
    found.set(by, context);
    entry(this.#ofFunction, context.fn, () => []).push(context);
    this.#known.changed();
    return context;
  }

  /**
   * The name that `variable` is where `node` reads it in the turn that is walked. A function that runs later finds the
   * last name in a `var`.
   */
  keyOf(variable: ts.Symbol, node: ts.Node): Key | undefined {
    const turn = outward(this.#current).find((each): each is TurnContext => isTurn(each) && each.variable === variable);
    const isRead = turn && (isBlockScoped(variable.valueDeclaration!) || codeAround(node) === codeAround(turn.loop));
    return isRead ? turn.key : undefined;
  }

  /** The contexts of the calls that `statement`, at the top of the file, makes itself. */
  startedBy(statement: ts.Node): CallContext[] {
    this.#known.read();
    const contexts = [...this.#ofFunction.values()].flat();
    return contexts.filter(isCall).filter((context) => context.statement === statement);
  }

  /**
   * Whether what `node` creates here is one object: it stands in no loop, and in no function that can run again.
   */
  isOnlyOne(node: ts.Node, runs: Runs): boolean {
    const context = this.at(node);
    for (let at = node.parent; at; at = at.parent) {
      if (api.isIterationStatement(at, false)) return false;
      if (context && at === context.fn) {
        if (isOfReceiver(context)) return false;
        if (isTurn(context)) {
          // A name has one turn, and all indexes of a text share theirs.
          if (typeof context.key !== "string") return false;
          return this.within(context.outer, () => this.isOnlyOne(context.loop, runs));
        }
        return runs.isRunOnce(context) && this.within(undefined, () => this.isOnlyOne(context.call, runs));
      }
      // These run with what is around the class.
      if (api.isComputedPropertyName(at) || api.isDecorator(at)) at = at.parent;
      else if (runsApart(at)) return runs.isCodeRunOnce(at);
    }
    return true;
  }

  /** What `get` gives for `node` in each context it can run in: within one that has it, only there and in its turns. */
  each<T>(node: ts.Node, get: () => T): T[] {
    const here = this.at(node) ?? (this.#current?.fn === node ? this.#current : undefined);
    if (here && !this.#hasParts) return [get()];
    this.#known.read();
    const contexts: Context[] = [];
    if (this.#ofFunction.size > 0)
      for (let outer = node; outer; outer = outer.parent) contexts.push(...(this.#ofFunction.get(outer) ?? []));
    if (!here) return [undefined, ...contexts].map((context) => this.within(context, get));
    const parts = contexts.filter((context) => !isCall(context) && outward(context.outer).includes(here));
    return [get(), ...parts.map((part) => this.within(part, get))];
  }
}

/** What the map has under `key`, where `make` puts it first. */
export function entry<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  if (!map.has(key)) map.set(key, make());
  return map.get(key)!;
}

/** Whether it declares a `let`, a `const` or a class. */
export const isBlockScoped = (declaration: ts.Declaration): boolean =>
  api.isClassDeclaration(declaration) || (api.getCombinedNodeFlags(declaration) & api.NodeFlags.BlockScoped) !== 0;

/** The context and those around it. */
export function outward(context: Context | undefined): Context[] {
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

/** Also by `(function () { … }).call(this)`. */
function isCalledInPlace(fn: ts.Node): boolean {
  if (!api.isExpression(fn)) return false;
  const { parent } = outermostParenthesized(fn);
  return callInPlace(fn) !== undefined || (api.isPropertyAccessExpression(parent) && callInPlace(parent) !== undefined);
}
