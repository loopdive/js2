// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions and classes of a file: what evaluating one creates, and what its body does.
import { isStrictContext } from "../../../shared/is-strict-function.js";
import { ts } from "../../../ts-api.js";
import { copyOf, PerCopy } from "./copies.js";
import type { Evaluation, Place } from "./evaluation.js";
import { join, type Known, NONE, OBJECT, objectsOf, only, UNDEFINED } from "./known.js";
import type { Key } from "./objects.js";
import type { Activation } from "./functions.js";
import { type FunctionNode, hasModifier, isFunction } from "./source-index.js";

/** `new Token(…)` gives a Token, where `Token` is a function or a variable that holds one. */
function instanceName(fn: FunctionNode | ts.ClassLikeDeclaration): string {
  const { parent } = fn;
  const name = fn.name ?? (ts.isVariableDeclaration(parent) ? parent.name : undefined);
  return name && ts.isIdentifier(name) ? name.text : OBJECT;
}

export class Definitions {
  constructor(
    private readonly evaluation: Evaluation,
    private readonly checker: ts.TypeChecker,
  ) {}

  readonly #places = new PerCopy<Place>();

  /** The place of the code around a function or class is kept for its body. */
  #enclosed(node: ts.Node): void {
    this.#places.get(node, "place", this.evaluation.flow.copy, () => this.evaluation.place);
  }

  body(fn: FunctionNode): void {
    for (const activation of this.evaluation.flow.functions.reached(fn))
      this.evaluation.flow.within(activation.copy, () => {
        this.evaluation.flow.running = activation;
        this.#body(fn, activation);
        this.evaluation.flow.running = undefined;
      });
  }

  #body(fn: FunctionNode, activation: Activation): void {
    const around = this.#places.find(fn, "place", copyOf(fn, activation.copy)) ?? {};
    const own = ts.isArrowFunction(fn) ? around.own : activation;
    this.evaluation.within({ ...around, fn: activation, own }, () => {
      fn.parameters.forEach((parameter, index) => {
        const passed = activation.parameters[index]!;
        const value = this.evaluation.names.isAliased(fn)
          ? join(passed, this.evaluation.flow.elements(only(activation.all), fn))
          : passed;
        this.evaluation.stores.assign(parameter.name, this.evaluation.stores.orDefault(value, parameter.initializer));
        // In sloppy code a store in a parameter shows in `arguments`.
        const held = !isStrictContext(fn) && this.evaluation.names.held(parameter);
        if (held) activation.all.elements.add(held);
      });
      if (!fn.body) return;
      if (!ts.isBlock(fn.body)) return activation.result.add(this.evaluation.expression(fn.body));
      this.evaluation.statements.statement(fn.body);
      if ((fn.flags & ts.NodeFlags.HasImplicitReturn) !== 0) activation.result.add(UNDEFINED);
    });
  }

  function(fn: FunctionNode): Known {
    this.#enclosed(fn);
    const made = only(this.evaluation.flow.functions.functionObject(fn, instanceName(fn)));
    if (ts.isFunctionExpression(fn) && fn.name)
      this.evaluation.names.bind(this.checker.getSymbolAtLocation(fn.name), made);
    return made;
  }

  class(node: ts.ClassLikeDeclaration): Known {
    const heritage = node.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    const parent = heritage && this.evaluation.expression(heritage.expression);
    const object = this.evaluation.flow.functions.classObject(node, instanceName(node), parent);
    const made = only(object);
    if (node.name) this.evaluation.names.bind(this.checker.getSymbolAtLocation(node.name), made);
    const instance = this.evaluation.flow.functions.activation(node);
    for (const member of node.members) {
      const isStatic = ts.isClassStaticBlockDeclaration(member) || hasModifier(member, ts.ModifierFlags.Static);
      const self = this.evaluation.flow.functions.activation(member);
      if (isStatic) self.self.add(made);
      const own = isStatic ? self : instance;
      const home = isStatic ? object : this.evaluation.flow.functions.prototypeOf(node);
      const place: Place = { own, inClass: node, home };
      // The names are evaluated with the class, outside of its members.
      const keys = member.name ? this.evaluation.nameKeys(member.name) : [];
      this.evaluation.within(place, () => {
        if (ts.isClassStaticBlockDeclaration(member)) return this.evaluation.statements.statement(member.body);
        if (ts.isPropertyDeclaration(member)) {
          const value = member.initializer ? this.evaluation.expression(member.initializer) : UNDEFINED;
          this.define(isStatic ? made : own.self, keys, value, false);
        } else if (isFunction(member) && !ts.isConstructorDeclaration(member)) this.member(only(home), keys, member);
        else if (isFunction(member)) this.#enclosed(member);
      });
    }
    return made;
  }

  /** A method or accessor of a class or an object literal. */
  member(target: Known, keys: readonly Key[], member: FunctionNode): void {
    const fn = this.function(member);
    const accessor = ts.isGetAccessor(member) ? "get" : ts.isSetAccessor(member) ? "set" : undefined;
    if (accessor) for (const object of objectsOf(target)) for (const key of keys) object.define(accessor, key, fn);
    this.define(target, keys, accessor ? NONE : fn, accessor !== "set");
  }

  /** Creates a property with its object; `isAlways` where nothing can see the object without it. */
  define(target: Known, keys: readonly Key[], value: Known, isAlways: boolean): void {
    for (const key of keys) this.evaluation.flow.store(target, key, value);
    const [name] = keys;
    if (isAlways && keys.length === 1 && typeof name === "string")
      for (const object of objectsOf(target)) object.always(name);
  }
}
