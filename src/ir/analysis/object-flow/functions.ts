// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions and classes of a file as objects, and what reaches each of them over all its calls.
import { isStrictContext } from "../../../shared/is-strict-function.js";
import { ts } from "../../../ts-api.js";
import { type Copy, copyOf, PerCopy } from "./copies.js";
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
import { type Cell } from "./cell.js";
import { type AbstractObject, argument, type Arguments, argumentsFrom, type Shape } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import { type FunctionNode, hasModifier } from "./source-index.js";
import { earlierOf, type Time } from "./start-order.js";

/** What reaches one function, over all its calls. */
export interface Activation {
  readonly copy?: Copy;
  isReached: boolean;
  /** When it runs for the first time. */
  first: Time;
  readonly self: Cell;
  readonly parameters: readonly Cell[];
  readonly all: AbstractObject;
  readonly result: Cell;
  readonly yielded: Cell;
  readonly sent: Cell;
}

export class Functions {
  readonly #activations = new PerCopy<Activation>();

  constructor(private readonly flow: ProgramFlow) {}

  /** In the copy that is walked. */
  activation(fn: ts.Node): Activation {
    return this.#activations.get(fn, "activation", this.flow.copy, () => this.#newActivation(fn));
  }

  /** The copies that something calls. */
  reached(fn: ts.Node): Activation[] {
    return this.#activations.all(fn, "activation").filter(({ isReached }) => isReached);
  }

  #newActivation(fn: ts.Node): Activation {
    const parameters = ts.isFunctionLike(fn) ? fn.parameters : [];
    return {
      copy: this.flow.copy,
      isReached: false,
      first: "end",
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
  }

  /** `fn` runs with these values. */
  enter(fn: ts.Node, self: Known, { listed, more }: Arguments): Activation {
    const activation = this.activation(fn);
    const first = earlierOf(activation.first, this.flow.now());
    if (!activation.isReached || first !== activation.first) this.flow.growth.count++;
    activation.isReached = true;
    activation.first = first;
    activation.self.add(self);
    activation.parameters.forEach((cell, index) => {
      const isRest = ts.isFunctionLike(fn) && fn.parameters[index]!.dotDotDotToken;
      if (isRest)
        return cell.add(this.flow.builtIns.array(fn.parameters[index]!, argumentsFrom({ listed, more }, index)));
      cell.add(argument({ listed, more }, index));
    });
    activation.all.elements.add(argumentsFrom({ listed, more }, 0));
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
    const isAsync = hasModifier(fn, ts.ModifierFlags.Async);
    if (fn.asteriskToken)
      return this.flow.builtIns.iterator(fn, join(yielded, result), {
        prototype: only(this.flow.within(copyOf(fn, this.flow.copy), () => this.#generatorPrototype(fn, isAsync))),
        sent,
        isAsync,
      });
    if (!isAsync) return result;
    return this.flow.builtIns.promise(fn, result);
  }

  functionObject(fn: FunctionNode, name: string): AbstractObject {
    const kind = `${hasModifier(fn, ts.ModifierFlags.Async) ? "Async" : ""}${fn.asteriskToken ? "Generator" : ""}Function`;
    const isConstructor = kind === "Function" && (ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn));
    const { copy } = this.flow;
    const call = (self: Known, args: Arguments): Known => this.flow.inCopy(fn, copy, () => this.#run(fn, self, args));
    const create = (): AbstractObject => {
      const { parameters, body } = fn as ts.FunctionDeclaration;
      return this.flow.within(copy, () =>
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
    const own = node.members.find(
      (member): member is ts.ConstructorDeclaration => ts.isConstructorDeclaration(member) && member.body !== undefined,
    );
    const { copy } = this.flow;
    const construct = (self: Known, args: Arguments, at: ts.Node): Known =>
      this.flow.within(copy, () => {
        this.enter(node, self, { listed: [] });
        if (!parent) return own ? this.#run(own, self, args) : NONE;
        const made = own ? this.#run(own, self, args) : this.constructParent(node, self, args, at);
        return join(made, this.activation(node).result);
      });
    const shape = this.#functionShape;
    const object: AbstractObject = this.flow.objectAt(node, "function", {
      ...shape,
      prototype: parent ? objectPart(parent) : shape.prototype,
      code: {
        call: () => NONE,
        construct,
        create: () => {
          const { parameters, body } = own ?? {};
          const fields = node.members.filter(
            (member): member is ts.PropertyDeclaration =>
              ts.isPropertyDeclaration(member) && !hasModifier(member, ts.ModifierFlags.Static),
          );
          return this.flow.within(copy, () =>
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
    if (prototypes.open) this.flow.callOutside(self, args);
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
    object.store("prototype", only(prototype), () => NONE, { isFirst: true });
    object.always("prototype");
    prototype.store("constructor", only(object), () => NONE);
    prototype.always("constructor");
  }

  #instance(node: ts.Node, name: string, maker: AbstractObject, start: Start): AbstractObject {
    const prototype = this.flow.read(only(maker), "prototype", node);
    const instance = this.flow.objectAt(node, "instance", { name, prototype });
    instance.startWith(
      fieldsFromTheStart(start, (callee, isMethod) => this.#helpers(only(instance), callee, isMethod)),
    );
    return instance;
  }

  /** The functions that a constructor calls on its new object `self`. */
  #helpers(self: Known, callee: ts.Expression, isMethod: boolean): ts.Node[] | undefined {
    const { flow } = this;
    const value = isMethod
      ? flow.read(self, (callee as ts.PropertyAccessExpression).name.text, callee)
      : flow.valueAt(callee);
    const functions = objectsOf(value).filter(({ code }) => code);
    const isKnown = functions.every(
      ({ at, isBuiltIn, code }) => !isBuiltIn && !code!.isClass && typeof at !== "string",
    );
    return isKnown && !value.open && !value.types.has("Function")
      ? functions.map(({ at }) => at as ts.Node)
      : undefined;
  }
}
