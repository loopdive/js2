// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions and classes of a file: what evaluating one creates, and what its body does.
import type ts from "typescript";
import { ts as api } from "../../../../src/ts-api.ts";
import type { Evaluation, Place } from "./evaluation.mts";
import { join, type Known, NONE, OBJECT, objectsOf, only, UNDEFINED } from "./known.mts";
import type { Names } from "./names.mts";
import type { Key } from "./objects.mts";
import type { ProgramFlow } from "./program-flow.mts";
import { type FunctionNode, isFunction } from "./source-index.mts";
import type { Stores } from "./stores.mts";

/** `new Token(…)` gives a Token, where `Token` is a function or a variable that holds one. */
function instanceName(fn: FunctionNode | ts.ClassLikeDeclaration): string {
  const { parent } = fn;
  const name = fn.name ?? (api.isVariableDeclaration(parent) ? parent.name : undefined);
  return name && api.isIdentifier(name) ? name.text : OBJECT;
}

export class Definitions {
  constructor(
    private readonly evaluation: Evaluation,
    private readonly checker: ts.TypeChecker,
  ) {}

  private get flow(): ProgramFlow {
    return this.evaluation.flow;
  }

  private get names(): Names {
    return this.evaluation.names;
  }

  private get stores(): Stores {
    return this.evaluation.stores;
  }

  readonly #places = new Map<ts.Node, Place>();

  /** The place of the code around a function or class is kept for its body. */
  #enclosed(node: ts.Node): void {
    this.#places.set(node, this.evaluation.place);
  }

  body(fn: FunctionNode): void {
    const activation = this.flow.functions.activation(fn);
    const around = this.#places.get(fn) ?? {};
    const own = api.isArrowFunction(fn) ? around.own : activation;
    this.evaluation.within({ ...around, fn: activation, own }, () => {
      fn.parameters.forEach((parameter, index) => {
        const passed = activation.parameters[index]!;
        const value = this.names.isAliased(fn) ? join(passed, this.flow.elements(only(activation.all), fn)) : passed;
        this.stores.assign(parameter.name, this.stores.orDefault(value, parameter.initializer));
      });
      if (!fn.body) return;
      if (!api.isBlock(fn.body)) return activation.result.add(this.evaluation.expression(fn.body));
      this.evaluation.statements.statement(fn.body);
      if ((fn.flags & api.NodeFlags.HasImplicitReturn) !== 0) activation.result.add(UNDEFINED);
    });
  }

  function(fn: FunctionNode): Known {
    this.#enclosed(fn);
    const made = only(this.flow.functions.functionObject(fn, instanceName(fn)));
    if (api.isFunctionExpression(fn) && fn.name) this.names.bind(this.checker.getSymbolAtLocation(fn.name), made);
    return made;
  }

  class(node: ts.ClassLikeDeclaration): Known {
    const heritage = node.heritageClauses?.find(({ token }) => token === api.SyntaxKind.ExtendsKeyword)?.types[0];
    const parent = heritage && this.evaluation.expression(heritage.expression);
    const object = this.flow.functions.classObject(node, instanceName(node), parent);
    const made = only(object);
    if (node.name) this.names.bind(this.checker.getSymbolAtLocation(node.name), made);
    const instance = this.flow.functions.activation(node);
    for (const member of node.members) {
      const isStatic =
        api.isClassStaticBlockDeclaration(member) ||
        (api.canHaveModifiers(member) &&
          api.getModifiers(member)?.some(({ kind }) => kind === api.SyntaxKind.StaticKeyword) === true);
      const self = this.flow.functions.activation(member);
      if (isStatic) self.self.add(made);
      const own = isStatic ? self : instance;
      const home = isStatic ? object : this.flow.functions.prototypeOf(node);
      const place: Place = { own, inClass: node, home };
      // The names are evaluated with the class, outside of its members.
      const keys = member.name ? this.evaluation.nameKeys(member.name) : [];
      this.evaluation.within(place, () => {
        if (api.isClassStaticBlockDeclaration(member)) return this.evaluation.statements.statement(member.body);
        if (api.isPropertyDeclaration(member)) {
          const value = member.initializer ? this.evaluation.expression(member.initializer) : UNDEFINED;
          this.define(isStatic ? made : own.self, keys, value, isStatic || !parent);
        } else if (isFunction(member) && !api.isConstructorDeclaration(member)) this.member(only(home), keys, member);
        else if (isFunction(member)) this.#enclosed(member);
      });
    }
    return made;
  }

  /** A method or accessor of a class or an object literal. */
  member(target: Known, keys: readonly Key[], member: FunctionNode): void {
    const fn = this.function(member);
    const accessor = api.isGetAccessor(member) ? "get" : api.isSetAccessor(member) ? "set" : undefined;
    if (accessor) for (const object of objectsOf(target)) for (const key of keys) object.define(accessor, key, fn);
    this.define(target, keys, accessor ? NONE : fn, accessor !== "set");
  }

  /** Creates a property with its object; `isAlways` where nothing can see the object without it. */
  define(target: Known, keys: readonly Key[], value: Known, isAlways: boolean): void {
    for (const key of keys) this.flow.store(target, key, value);
    const [name] = keys;
    if (isAlways && keys.length === 1 && typeof name === "string")
      for (const object of objectsOf(target)) object.always(name);
  }
}
