// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10944) Tells the objects of a class apart by the `new` that makes them, and what its methods do on each. Joined over
// all its objects, a list class such as `Vector` would hold in each list what any of them holds.
import type ts from "typescript";
import { type Context, isOfReceiver, outward } from "./contexts.js";
import { isNothing, join, keep, type Known, NONE, objectsOf, only } from "./known.js";
import { type AbstractObject, type Arguments, argumentsFrom, type Shape } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import type { FunctionNode } from "./source-index.js";

/**
 * An object that a method makes is also told apart by the object of the method, as the nodes of two lists are. Going on
 * from there for what the nodes make gained nothing in the programs measured, and multiplies the objects.
 */
const MOST_MAKERS = 1;

export interface ReceiverCall {
  readonly self: Known;
  readonly args: Arguments;
  /** What the code that makes it belongs to. */
  readonly caller?: Context;
}

/** The objects whose methods run `context`, the objects whose methods made those, and so on. */
const makersIn = (context: Context | undefined): readonly AbstractObject[] =>
  outward(context)
    .filter(isOfReceiver)
    .flatMap(({ receiver }) => [receiver, ...makersIn(receiver.origin.context)]);

export class Receivers {
  /** One `new` can make objects of several classes. */
  readonly #roles: ReadonlyMap<ts.Node, string>;
  readonly #objects = new Set<AbstractObject>();

  constructor(
    private readonly flow: ProgramFlow,
    classes: ReadonlySet<ts.Node>,
  ) {
    this.#roles = new Map([...classes].map((node, index) => [node, `object of class ${index}`]));
  }

  readonly has = (object: AbstractObject): boolean => this.#objects.has(object);

  /** What `at` makes of the class or constructor `node`; undefined where its objects are not told apart. */
  objectAt(at: ts.Node, node: ts.Node, shape: Shape): AbstractObject | undefined {
    const role = this.#roles.get(node);
    if (role === undefined) return undefined;
    const { contexts } = this.flow;
    const makers = makersIn(contexts.at(at));
    // A list that a method of lists makes, which could make another one in turn.
    const same = makers.find(({ origin }) => origin.at === at && origin.role === role);
    if (same) return same;
    const context = makers.length > MOST_MAKERS ? undefined : contexts.current;
    const object = contexts.within(context, () => this.flow.objectAt(at, role, shape));
    this.#objects.add(object);
    return object;
  }

  /**
   * Runs `fn` once for each such object that the call has for `this`, or for the one whose method hands such objects on, as
   * in `minimumBelow(this.root)`. Undefined where the call has to do with none.
   */
  run(
    fn: FunctionNode | ts.ClassLikeDeclaration,
    { self, args, caller }: ReceiverCall,
    run: (self: Known) => Known,
  ): Known | undefined {
    const { contexts } = this.flow;
    const around = contexts.current;
    const runFor = (receiver: AbstractObject, each: Known): Known =>
      contexts.within(contexts.ofReceiver(fn, receiver, around), () => run(each));
    const receivers = objectsOf(self).filter(this.has);
    if (receivers.length === 0) {
      const helped = outward(caller).find(isOfReceiver)?.receiver;
      return helped && objectsOf(argumentsFrom(args, 0)).some(this.has) ? runFor(helped, self) : undefined;
    }
    const others = keep(self, (type) => typeof type === "string" || !this.has(type));
    const results = receivers.map((receiver) => runFor(receiver, only(receiver)));
    return join(...results, isNothing(others) ? NONE : run(others));
  }
}
