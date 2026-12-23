// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions and classes of a file as objects, and what reaches each of them over all its calls.
import type ts from "typescript";
import { isStrictContext } from "../../../../src/shared/is-strict-function.ts";
import { ts as api } from "../../../../src/ts-api.ts";
import { fieldsFromTheStart } from "./constructor-fields.mts";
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
  UNDEFINED,
} from "./known.mts";
import { type AbstractObject, type Arguments, argumentsFrom, type Cell, type Shape } from "./objects.mts";
import type { ProgramFlow } from "./program-flow.mts";
import type { FunctionNode } from "./source-index.mts";

/** What reaches one function, over all its calls. */
export interface Activation {
  isReached: boolean;
  readonly self: Cell;
  readonly parameters: readonly Cell[];
  readonly all: AbstractObject;
  readonly result: Cell;
  readonly yielded: Cell;
  readonly sent: Cell;
}

const has = (node: ts.Node, flag: ts.ModifierFlags): boolean =>
  api.canHaveModifiers(node) && (api.getCombinedModifierFlags(node as ts.Declaration) & flag) !== 0;

export class Functions {
  readonly #activations = new Map<ts.Node, Activation>();

  constructor(private readonly flow: ProgramFlow) {}

  activation(fn: ts.Node): Activation {
    const known = this.#activations.get(fn);
    if (known) return known;
    const parameters = api.isFunctionLike(fn) ? fn.parameters : [];
    const made: Activation = {
      isReached: false,
      self: this.flow.cell(),
      parameters: parameters.map(this.flow.cell),
      all: this.flow.objectAt(fn, "arguments", {
        name: "IArguments",
        prototype: this.flow.builtIns.prototype("Object"),
        isIterable: true,
      }),
      result: this.flow.cell(),
      yielded: this.flow.cell(),
      sent: this.flow.cell(),
    };
    made.all.store("length", NUMBER, () => NONE);
    made.all.always("length");
    made.all.store("callee", only("Function"), () => NONE);
    this.#activations.set(fn, made);
    return made;
  }

  /** `fn` runs with these values. */
  enter(fn: ts.Node, self: Known, { listed, more }: Arguments): Activation {
    const activation = this.activation(fn);
    if (!activation.isReached) this.flow.growth.count++;
    activation.isReached = true;
    activation.self.add(self);
    activation.parameters.forEach((cell, index) => {
      const isRest = api.isFunctionLike(fn) && fn.parameters[index]!.dotDotDotToken;
      if (isRest)
        return cell.add(this.flow.builtIns.array(fn.parameters[index]!, argumentsFrom({ listed, more }, index)));
      cell.add(listed[index] ?? (more ? join(more, UNDEFINED) : UNDEFINED));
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
    const isAsync = has(fn, api.ModifierFlags.Async);
    if (fn.asteriskToken) return this.flow.builtIns.iterator(fn, join(yielded, result), { sent, isAsync });
    if (!isAsync) return result;
    return this.flow.builtIns.promise(fn, result);
  }

  functionObject(fn: FunctionNode, name: string): AbstractObject {
    const kind = `${has(fn, api.ModifierFlags.Async) ? "Async" : ""}${fn.asteriskToken ? "Generator" : ""}Function`;
    const isConstructor = kind === "Function" && (api.isFunctionExpression(fn) || api.isFunctionDeclaration(fn));
    const call = (self: Known, args: Arguments): Known => this.#run(fn, self, args);
    const create = (): AbstractObject => this.#instance(fn, name, this.functionObject(fn, name), fn.body);
    const object = this.flow.objectAt(fn, "function", {
      ...this.#functionShape,
      prototype: this.flow.builtIns.prototype(kind),
      code: isConstructor ? { call, construct: call, create } : { call },
    });
    if (isConstructor) this.#givePrototype(fn, object);
    if (fn.asteriskToken) object.store("prototype", only(this.#plainPrototype(fn)), () => NONE);
    return object;
  }

  classObject(node: ts.ClassLikeDeclaration, name: string, parent: Known | undefined): AbstractObject {
    const constructor = node.members.find(
      (member): member is ts.ConstructorDeclaration =>
        api.isConstructorDeclaration(member) && member.body !== undefined,
    );
    const construct = (self: Known, args: Arguments, at: ts.Node): Known => {
      this.enter(node, self, { listed: [] });
      if (constructor) return this.#run(constructor, self, args);
      return parent ? this.constructParent(node, self, args, at) : NONE;
    };
    const shape = this.#functionShape;
    const object: AbstractObject = this.flow.objectAt(node, "function", {
      ...shape,
      prototype: parent ? objectPart(parent) : shape.prototype,
      code: {
        call: () => NONE,
        construct,
        create: () => this.#instance(node, name, object, parent ? undefined : constructor?.body),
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
    return only(...objectsOf(join(...results)));
  }

  prototypeOf(node: ts.ClassLikeDeclaration): AbstractObject {
    return this.flow.objectAt(node, "prototype", { name: OBJECT });
  }

  get #functionShape(): Shape {
    return {
      name: "Function",
      prototype: this.flow.builtIns.prototype("Function"),
      inherent: (name) => (name === "name" ? STRING : name === "length" ? NUMBER : undefined),
    };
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

  #instance(node: ts.Node, name: string, maker: AbstractObject, body: ts.ConciseBody | undefined): AbstractObject {
    const prototype = this.flow.read(only(maker), "prototype", node);
    const instance = this.flow.objectAt(node, "instance", { name, prototype });
    if (body && api.isBlock(body)) for (const field of fieldsFromTheStart(body)) instance.always(field);
    return instance;
  }
}
