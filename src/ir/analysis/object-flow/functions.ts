// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions and classes of a file as objects, and what reaches each of them over all its calls.
import type ts from "typescript";
import { suspends } from "../loop-counter.js";
import { isStrictContext } from "../../../shared/is-strict-function.js";
import { ts as api } from "../../../ts-api.js";
import { AFTER_THE_FILE } from "./clock.js";
import { fieldsFromTheStart, isFieldOfThis, type NewObject, type Start } from "./constructor-fields.js";
import {
  From,
  isNullish,
  isPrimitive,
  join,
  type Known,
  NONE,
  NUMBER,
  OBJECT,
  objectPart,
  objectsOf,
  only,
  open,
  openPart,
  STRING,
  type Type,
} from "./known.js";
import { type AbstractObject, argument, type Arguments, argumentsFrom, type Cell, type Shape } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import { type FunctionNode, hasModifier, isFunction } from "./source-index.js";

/** What reaches one function, over all its calls. */
export interface Activation {
  isReached: boolean;
  /** The first moment at which it runs. */
  since: number;
  readonly self: Cell;
  readonly parameters: readonly Cell[];
  readonly all: AbstractObject;
  readonly result: Cell;
  readonly yielded: Cell;
  readonly sent: Cell;
}

const CALL_OR_APPLY: ReadonlySet<ts.Node | string> = new Set(["Function.prototype.call", "Function.prototype.apply"]);

/** Runs to its end when it is called, with a `this` of its own. */
const isPlainFunction = (node: ts.Node): boolean => isFunction(node) && !api.isArrowFunction(node) && !suspends(node);

/** What `super(…)` can run, where the file shows all of it. */
function startsOf({ types, open: unknown }: Known): Start[] | undefined {
  const starts = [...types].map((type) => (typeof type === "string" ? undefined : type.code?.start));
  return unknown || starts.includes(undefined) ? undefined : (starts as Start[]);
}

export class Functions {
  readonly #activations = new Map<object, Activation>();
  readonly #callers = new Map<ts.Node, Set<ts.Node>>();

  constructor(private readonly flow: ProgramFlow) {}

  activation(fn: ts.Node): Activation {
    const run = this.flow.contexts.run(fn);
    const known = this.#activations.get(run);
    if (known) return known;
    const parameters = api.isFunctionLike(fn) ? fn.parameters : [];
    const made: Activation = {
      isReached: false,
      since: AFTER_THE_FILE,
      self: this.flow.cell(),
      parameters: parameters.map(this.flow.cell),
      all: this.flow.objectAt(fn, "arguments", {
        name: "IArguments",
        inherent: (name) => (name === "length" ? NUMBER : name === "callee" ? only("Function") : undefined),
        prototype: this.flow.builtIns.prototype("Object"),
        isIterable: true,
      }),
      result: this.flow.cell(),
      yielded: this.flow.cell(),
      sent: this.flow.cell(),
    };
    this.#activations.set(run, made);
    return made;
  }

  /** Walks the body at the first moment that it runs. */
  whenReached(fn: ts.Node, walk: () => void): void {
    if (this.isReached(fn)) this.flow.clock.at(this.activation(fn).since, walk);
  }

  isReached(fn: ts.Node): boolean {
    return this.#activations.get(this.flow.contexts.run(fn))?.isReached === true;
  }

  /** (#9173) The code that calls `fn`, itself or as a built-in does with a callback. */
  callersOf(fn: ts.Node): ReadonlySet<ts.Node> {
    return this.#callers.get(fn) ?? new Set();
  }

  /** `fn` runs with these values. */
  enter(fn: ts.Node, self: Known, { listed, more }: Arguments): Activation {
    const { now } = this.flow.clock;
    const activation = this.activation(fn);
    if (!activation.isReached) this.flow.growth.count++;
    activation.isReached = true;
    if (now < activation.since) {
      activation.since = now;
      this.flow.growth.count++;
    }
    activation.self.add(self);
    activation.parameters.forEach((cell, index) => {
      const isRest = api.isFunctionLike(fn) && fn.parameters[index]!.dotDotDotToken;
      if (isRest)
        return cell.add(this.flow.builtIns.array(fn.parameters[index]!, argumentsFrom({ listed, more }, index)));
      cell.add(argument({ listed, more }, index));
    });
    activation.all.pass({ listed, more });
    return activation;
  }

  #run(fn: FunctionNode, self: Known, args: Arguments): Known {
    const isBoxed = !isStrictContext(fn) && [...self.types].some(isPrimitive);
    this.enter(fn, isBoxed ? this.#boxed(self, fn) : self, args);
    return this.resultOf(fn);
  }

  #boxed(self: Known, fn: FunctionNode): Known {
    const { audit, builtIns } = this.flow;
    const isGlobal = audit && [...self.types].some(isNullish);
    return join(
      only(...objectsOf(self)),
      openPart(self),
      isGlobal ? builtIns.globalObject(fn) : NONE,
      !audit || [...self.types].some((type) => isPrimitive(type) && !isNullish(type))
        ? open("this of a sloppy function", fn, From.given)
        : NONE,
    );
  }

  /** What a call of `fn` gives: the object that an async function or a generator makes, or what it returns. */
  resultOf(fn: FunctionNode): Known {
    const { result, yielded, sent } = this.activation(fn);
    const isAsync = hasModifier(fn, api.ModifierFlags.Async);
    if (fn.asteriskToken)
      return this.flow.builtIns.iterator(fn, join(yielded, result), {
        prototype: only(this.#generatorPrototype(fn, isAsync)),
        sent,
        isAsync,
      });
    if (!isAsync) return result;
    return this.flow.builtIns.promise(fn, result);
  }

  functionObject(fn: FunctionNode, name: string): AbstractObject {
    const kind = `${hasModifier(fn, api.ModifierFlags.Async) ? "Async" : ""}${fn.asteriskToken ? "Generator" : ""}Function`;
    const isConstructor = kind === "Function" && (api.isFunctionExpression(fn) || api.isFunctionDeclaration(fn));
    const { contexts } = this.flow;
    const around = contexts.at(fn);
    const callers = this.#callers.get(fn) ?? new Set();
    this.#callers.set(fn, callers);
    const call = (self: Known, args: Arguments, at: ts.Node): Known => {
      callers.add(at);
      const context = around ?? (this.#isCalledBy(object, at) ? contexts.ofCall(fn, at) : undefined);
      return contexts.within(context, () => this.#run(fn, self, args));
    };
    const { parameters, body } = fn;
    const start: Start = { parameters, body };
    const create = (): AbstractObject =>
      contexts.within(around, () => this.#instance(fn, name, this.functionObject(fn, name), start));
    const object = this.flow.objectAt(fn, "function", {
      ...this.#functionShape,
      prototype: this.flow.builtIns.prototype(kind),
      code: isConstructor ? { call, construct: call, create, start } : { call },
    });
    if (isConstructor) this.#givePrototype(fn, object);
    if (fn.asteriskToken)
      object.store("prototype", only(this.#generatorPrototype(fn, kind.startsWith("Async"))), () => NONE);
    return object;
  }

  classObject(node: ts.ClassLikeDeclaration, name: string, parent: Known | undefined): AbstractObject {
    const ctor = node.members.find(
      (member): member is ts.ConstructorDeclaration =>
        api.isConstructorDeclaration(member) && member.body !== undefined,
    );
    const { contexts } = this.flow;
    const around = contexts.at(node);
    const construct = (self: Known, args: Arguments, at: ts.Node): Known => {
      this.enter(node, self, { listed: [] });
      if (!parent) return ctor ? this.#run(ctor, self, args) : NONE;
      const made = ctor ? this.#run(ctor, self, args) : this.constructParent(node, self, args, at);
      return join(made, this.activation(node).result);
    };
    const start: Start = {
      fields: node.members.filter(
        (member): member is ts.PropertyDeclaration =>
          api.isPropertyDeclaration(member) && !hasModifier(member, api.ModifierFlags.Static),
      ),
      parameters: ctor?.parameters,
      body: ctor?.body,
      parents: parent && (() => startsOf(object.prototypes)),
    };
    const shape = this.#functionShape;
    const object: AbstractObject = this.flow.objectAt(node, "function", {
      ...shape,
      prototype: parent ? objectPart(parent) : shape.prototype,
      code: {
        call: () => NONE,
        construct: (self, args, at) => contexts.within(around, () => construct(self, args, at)),
        create: () => contexts.within(around, () => this.#instance(node, name, object, start)),
        start,
        isClass: true,
      },
    });
    object.fix("prototype");
    this.#givePrototype(node, object, parent && objectPart(this.flow.read(parent, "prototype", node)));
    return object;
  }

  /** `super(…)`, or what a derived class without a constructor does: gives the objects that a parent returns itself. */
  constructParent(node: ts.ClassLikeDeclaration, self: Known, args: Arguments, at: ts.Node): Known {
    const { prototypes } = this.flow.madeAt(node, "function")!;
    const results = objectsOf(prototypes).map(({ code }) => code?.construct?.(self, args, at) ?? NONE);
    if (prototypes.open) this.flow.outside.call(self, args);
    const { result, self: made } = this.activation(node);
    result.add(only(...objectsOf(join(...results))));
    // It gets the fields of the class.
    made.add(result);
    return result;
  }

  prototypeOf(node: ts.ClassLikeDeclaration): AbstractObject {
    return this.flow.madeAt(node, "prototype")!;
  }

  get #functionShape(): Shape {
    return {
      name: "Function",
      prototype: this.flow.builtIns.prototype("Function"),
      inherent: (name) => (name === "name" ? STRING : name === "length" ? NUMBER : undefined),
    };
  }

  #generatorPrototype(fn: FunctionNode, isAsync: boolean): AbstractObject {
    return this.#plainPrototype(fn, this.flow.builtIns.prototype(isAsync ? "AsyncIterator" : "Iterator"));
  }

  #plainPrototype(node: ts.Node, above = this.flow.builtIns.prototype("Object")): AbstractObject {
    return this.flow.objectAt(node, "prototype", { name: OBJECT, prototype: above });
  }

  #givePrototype(node: ts.Node, object: AbstractObject, above?: Known): void {
    const prototype = this.#plainPrototype(node, above);
    object.startWithValue("prototype", only(prototype));
    prototype.startWithValue("constructor", only(object));
  }

  #instance(node: ts.Node, name: string, maker: AbstractObject, start: Start): AbstractObject {
    const given = this.flow.read(only(maker), "prototype", node);
    const isObject = [...given.types].every((type) => typeof type !== "string");
    const prototype = isObject ? given : join(objectPart(given), this.flow.builtIns.prototype("Object"));
    const instance = this.flow.objectAt(node, "instance", { name, prototype });
    const callable: NewObject = {
      functions: (callee) =>
        this.#declarationsIn(
          // The code can belong to several constructors, each with a method of its own.
          isFieldOfThis(callee)
            ? this.flow.stored(only(instance), callee.name.text, callee)
            : this.flow.valueAt(callee),
        ),
      isCallOrApply: (callee) => this.#isCallOrApply(callee),
      hasAccessor: (name) => instance.runsCode(name),
    };
    instance.startWith(fieldsFromTheStart(start, callable));
    return instance;
  }

  #isCallOrApply(callee: ts.Expression): boolean {
    const { types, open: unknown } = this.flow.valueAt(callee);
    const isEither = (type: Type): boolean =>
      type === "undefined" || (typeof type !== "string" && CALL_OR_APPLY.has(type.origin.at));
    return !unknown && [...types].every(isEither);
  }

  /** `at` calls the function itself, and does not only pass it to one that does. */
  #isCalledBy(fn: AbstractObject, at: ts.Node): boolean {
    if (!api.isCallExpression(at)) return false;
    const { expression } = at;
    if (this.flow.valueAt(expression).types.has(fn)) return true;
    return (
      api.isPropertyAccessExpression(expression) &&
      this.#isCallOrApply(expression) &&
      this.flow.valueAt(expression.expression).types.has(fn)
    );
  }

  /** The functions of the file that a call of `callee` runs at once on the `this` it is given, where it runs no other. */
  #declarationsIn(callee: Known): FunctionNode[] | undefined {
    if (callee.open || callee.types.has("Function")) return undefined;
    const found = objectsOf(callee).filter(({ code }) => code !== undefined);
    const nodes = found.map(({ origin }) => origin.at).filter((at) => typeof at !== "string" && isPlainFunction(at));
    return nodes.length === found.length ? (nodes as FunctionNode[]) : undefined;
  }
}
