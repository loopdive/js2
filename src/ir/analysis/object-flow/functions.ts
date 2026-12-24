// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions and classes of a file as objects, and what reaches each of them over all its calls.
import type ts from "typescript";
import { isStrictContext } from "../../../shared/is-strict-function.js";
import { ts as api } from "../../../ts-api.js";
import { AFTER_THE_FILE } from "./clock.js";
import { fieldsFromTheStart, type Start } from "./constructor-fields.js";
import {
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
  STRING,
} from "./known.js";
import { type AbstractObject, argument, type Arguments, argumentsFrom, type Cell, type Shape } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import { type FunctionNode, hasModifier } from "./source-index.js";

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

export class Functions {
  readonly #activations = new Map<object, Activation>();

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
    this.enter(fn, isBoxed ? join(only(...objectsOf(self)), open("this of a sloppy function", fn)) : self, args);
    return this.resultOf(fn);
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
    const call = (self: Known, args: Arguments, at: ts.Node): Known =>
      contexts.within(around ?? contexts.ofCall(fn, at), () => this.#run(fn, self, args));
    const create = (): AbstractObject => {
      const { parameters, body } = fn as ts.FunctionDeclaration;
      return contexts.within(around, () =>
        this.#instance(fn, name, this.functionObject(fn, name), { parameters, body }),
      );
    };
    const object = this.flow.objectAt(fn, "function", {
      ...this.#functionShape,
      prototype: this.flow.builtIns.prototype(kind),
      code: isConstructor ? { call, construct: call, create } : { call },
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
    const shape = this.#functionShape;
    const object: AbstractObject = this.flow.objectAt(node, "function", {
      ...shape,
      prototype: parent ? objectPart(parent) : shape.prototype,
      code: {
        call: () => NONE,
        construct: (self, args, at) => contexts.within(around, () => construct(self, args, at)),
        create: () => {
          const { parameters, body } = ctor ?? {};
          const fields = node.members.filter(
            (member): member is ts.PropertyDeclaration =>
              api.isPropertyDeclaration(member) && !hasModifier(member, api.ModifierFlags.Static),
          );
          return contexts.within(around, () =>
            this.#instance(node, name, object, parent ? {} : { fields, parameters, body }),
          );
        },
        isClass: true,
      },
    });
    this.#givePrototype(node, object, parent && objectPart(this.flow.read(parent, "prototype", node)));
    return object;
  }

  /** `super(…)`, or what a derived class without a constructor does: gives the objects that a parent returns itself. */
  constructParent(node: ts.ClassLikeDeclaration, self: Known, args: Arguments, at: ts.Node): Known {
    const { prototypes } = this.flow.madeAt(node, "function")!;
    const results = objectsOf(prototypes).map(({ code }) => code?.construct?.(self, args, at) ?? NONE);
    if (prototypes.open) this.flow.outside.call(self, args);
    const { result } = this.activation(node);
    result.add(only(...objectsOf(join(...results))));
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
    object.store("prototype", only(prototype), () => NONE);
    object.always("prototype");
    prototype.store("constructor", only(object), () => NONE);
    prototype.always("constructor");
  }

  #instance(node: ts.Node, name: string, maker: AbstractObject, start: Start): AbstractObject {
    const prototype = this.flow.read(only(maker), "prototype", node);
    const instance = this.flow.objectAt(node, "instance", { name, prototype });
    for (const field of fieldsFromTheStart(start)) instance.always(field);
    return instance;
  }
}
