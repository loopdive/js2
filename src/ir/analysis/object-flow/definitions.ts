// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions and classes of a file: what evaluating one creates, and what its body does.
import type ts from "typescript";
import { decoratorsOf, isClassConstructor } from "../../../shared/class-syntax.js";
import { ts as api } from "../../../ts-api.js";
import { AFTER_THE_FILE, BEFORE_THE_FILE } from "./clock.js";
import type { Evaluation, Place } from "./evaluation.js";
import { join, type Known, NONE, OBJECT, objectsOf, only, open, UNDEFINED } from "./known.js";
import type { Key } from "./objects.js";
import { runsInOrder } from "./start-up.js";
import { type FunctionNode, hasModifier, isFunction } from "./source-index.js";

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

  readonly #places = new Map<object, Place>();

  /** The place of the code around a function or class is kept for its body. */
  #enclosed(node: ts.Node): void {
    this.#places.set(this.evaluation.flow.contexts.copy(node, node), this.evaluation.place);
  }

  body(fn: FunctionNode): void {
    const { clock, contexts, functions } = this.evaluation.flow;
    const { statement } = this.evaluation.statements;
    const activation = functions.activation(fn);
    const around = this.#places.get(this.evaluation.flow.contexts.copy(fn, fn)) ?? {};
    const own = api.isArrowFunction(fn) ? around.own : activation;
    this.evaluation.within({ ...around, fn: activation, own }, () => {
      fn.parameters.forEach((parameter, index) => {
        const passed = activation.parameters[index]!;
        const value = this.evaluation.names.isAliased(fn)
          ? join(passed, this.evaluation.flow.elements(only(activation.all), fn))
          : passed;
        this.evaluation.stores.assign(parameter.name, this.evaluation.stores.orDefault(value, parameter.initializer));
        // In sloppy code a store in a parameter shows in `arguments`.
        const held = !this.evaluation.flow.isStrict(fn) && this.evaluation.names.declared(parameter);
        if (held) activation.all.put(index, held);
        if (api.isParameterPropertyDeclaration(parameter, fn) && api.isIdentifier(parameter.name))
          this.define(activation.self, [parameter.name.text], this.evaluation.names.declared(parameter) ?? NONE, false);
      });
      if (!fn.body) return;
      if (!api.isBlock(fn.body)) return activation.result.add(this.evaluation.expression(fn.body));
      const { current } = contexts;
      if (current?.fn === fn && current.statement) clock.inOrder(fn.body.statements, current.turn, statement);
      else if (runsInOrder(fn.body)) fn.body.statements.forEach(this.evaluation.statements.atTop);
      else statement(fn.body);
      if ((fn.flags & api.NodeFlags.HasImplicitReturn) !== 0) activation.result.add(UNDEFINED);
    });
  }

  function(fn: FunctionNode): Known {
    this.#enclosed(fn);
    const made = only(this.evaluation.flow.functions.functionObject(fn, instanceName(fn)));
    if (api.isFunctionExpression(fn) && fn.name)
      this.evaluation.names.bind(this.checker.getSymbolAtLocation(fn.name), made);
    return made;
  }

  class(node: ts.ClassLikeDeclaration): Known {
    const heritage = node.heritageClauses?.find(({ token }) => token === api.SyntaxKind.ExtendsKeyword)?.types[0];
    const parent = heritage && this.evaluation.expression(heritage.expression);
    const object = this.evaluation.flow.functions.classObject(node, instanceName(node), parent);
    const made = only(object);
    if (node.name) this.evaluation.names.bind(this.checker.getSymbolAtLocation(node.name), made);
    const instance = this.evaluation.flow.functions.activation(node);
    for (const member of node.members) {
      const isStatic = api.isClassStaticBlockDeclaration(member) || hasModifier(member, api.ModifierFlags.Static);
      const self = this.evaluation.flow.functions.activation(member);
      if (isStatic) self.self.add(made);
      const own = isStatic ? self : instance;
      const home = isStatic ? object : this.evaluation.flow.functions.prototypeOf(node);
      const place: Place = { own, inClass: node, home };
      // The names are evaluated with the class, outside of its members. The parser gives a static method named
      // `constructor` no name.
      const keys = member.name ? this.evaluation.nameKeys(member.name) : ["constructor"];
      this.evaluation.within(place, () => {
        if (api.isClassStaticBlockDeclaration(member)) return this.evaluation.statements.statement(member.body);
        if (api.isPropertyDeclaration(member)) {
          const { clock, functions } = this.evaluation.flow;
          const store = (into: Known): void => {
            const value = member.initializer ? this.evaluation.expression(member.initializer) : UNDEFINED;
            this.define(into, keys, value, false);
          };
          if (isStatic) clock.at(clock.now, () => store(made), clock.stores);
          // That of an instance runs for each `new`.
          else
            functions.onInstances(node, (instances, own) =>
              clock.at(clock.now, () => this.evaluation.within({ ...place, own }, () => store(instances))),
            );
        } else if (isFunction(member) && !isClassConstructor(member)) {
          // An object that a parent returns inherits nothing from the class, and gets the private methods itself.
          const isGiven = !isStatic && api.isPrivateIdentifier(member.name!);
          this.member(isGiven ? join(only(home), instance.result) : only(home), keys, member);
        } else if (isFunction(member)) this.#enclosed(member);
      });
    }
    return join(
      made,
      this.#decorated(
        node,
        only(object, this.evaluation.flow.functions.prototypeOf(node), ...objectsOf(instance.self)),
      ),
    );
  }

  /** A decorator can put anything in the place of what it stands on. */
  #decorated(node: ts.ClassLikeDeclaration, objects: Known): Known {
    const { flow, names } = this.evaluation;
    const decorators = [node, ...node.members].flatMap(decoratorsOf);
    if (decorators.length === 0) return NONE;
    const replaced = open("class with a decorator", node);
    flow.outside.handOutLoose(
      join(objects, ...decorators.map(({ expression }) => this.evaluation.expression(expression))),
    );
    for (const { name } of node.members)
      if (name) for (const key of this.evaluation.nameKeys(name)) flow.store(objects, key, replaced);
    if (node.name) names.bind(this.checker.getSymbolAtLocation(node.name), replaced);
    return replaced;
  }

  /** A method or accessor of a class or an object literal. */
  member(target: Known, keys: readonly Key[], member: FunctionNode): void {
    const fn = this.function(member);
    const accessor = api.isGetAccessor(member) ? "get" : api.isSetAccessor(member) ? "set" : undefined;
    if (accessor) for (const key of keys) this.evaluation.flow.defineAccessor(target, key, accessor, fn, member);
    this.define(target, keys, accessor ? NONE : fn, accessor !== "set");
  }

  /** Creates a property with its object; `isAlways` where nothing can see the object without it. */
  define(target: Known, keys: readonly Key[], value: Known, isAlways: boolean): void {
    for (const key of keys) this.evaluation.flow.define(target, key, value);
    const names = keys.filter((key) => typeof key === "string");
    const isCertain = keys.length === 1;
    for (const object of objectsOf(target))
      for (const name of names) {
        object.definesItself(name, isCertain ? BEFORE_THE_FILE : AFTER_THE_FILE);
        object.defineOnce(name, "several");
        if (isAlways && isCertain) object.always(name);
      }
  }
}
