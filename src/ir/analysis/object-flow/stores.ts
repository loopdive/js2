// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Where an assignment or a declaration puts its value: into names, properties and the parts of patterns.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { topStatementOf } from "./clock.js";
import type { Evaluation } from "./evaluation.js";
import { isNullish, join, keep, type Known, objectsOf, only, UNDEFINED } from "./known.js";
import type { Cell, Key } from "./objects.js";
import type { Certainty } from "./property-values.js";
import { isAlwaysRunBy, statementOf } from "./start-up.js";
import { storeWhereMissing } from "./store-where-missing.js";

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

const isThroughSuper = ({ expression }: Access): boolean => expression.kind === api.SyntaxKind.SuperKeyword;

export class Stores {
  /** The objects of every `with`. */
  readonly scopeObjects: Cell;

  constructor(
    private readonly evaluation: Evaluation,
    private readonly source: ts.SourceFile,
  ) {
    this.scopeObjects = evaluation.flow.cell();
  }

  assign(target: ts.Expression | ts.BindingName, value: Known): void {
    if (api.isObjectBindingPattern(target) || api.isArrayBindingPattern(target)) {
      this.#bindPattern(target, value);
      return;
    }
    if (!api.isExpression(target)) return;
    const node = skipOuterExpressions(target);
    if (api.isIdentifier(node)) this.bind(this.evaluation.symbolOf(node), node, value);
    else if (api.isPropertyAccessExpression(node)) this.#storeField(node, value);
    else if (api.isElementAccessExpression(node)) {
      const into = this.#storedIn(node);
      for (const key of this.evaluation.keysOf(node.argumentExpression)) this.#storeUnder(key, node, into, value);
    } else if (api.isObjectLiteralExpression(node)) this.#assignObject(node, value);
    else if (api.isArrayLiteralExpression(node)) this.#assignArray(node, value);
    else if (api.isBinaryExpression(node)) this.assign(node.left, this.orDefault(value, node.right));
  }

  #storeField(node: ts.PropertyAccessExpression, value: Known): void {
    const into = this.#storedIn(node);
    this.#storeUnder(node.name.text, node, into, value);
    const certainty = this.#certaintyOf(node);
    if (certainty === undefined || node.name.text === "__proto__") return;
    // A store in undefined or null throws, and nothing runs after it.
    const [object, ...others] = [...into.types].filter((type) => !isNullish(type));
    const isOne = !into.open && others.length === 0 && typeof object === "object" && object.origin.isOnlyOne();
    for (const each of objectsOf(into)) each.settle(node.name.text, isOne && certainty);
  }

  /** What the start-up code makes certain of `target`, or undefined where the code there never does. */
  #certaintyOf(target: ts.Node): Certainty | false | undefined {
    if (storeWhereMissing(topStatementOf(target))?.target === target) return "present";
    const { contexts, functions } = this.evaluation.flow;
    const statement = statementOf(target);
    if (!statement || api.isSourceFile(statement.parent)) return statement && "stored";
    const context = contexts.at(target);
    if (!context?.statement || !isAlwaysRunBy(context.fn, statement)) return undefined;
    const isRun = statementOf(context.call)?.parent === context.statement.parent && functions.isRunOnce(context);
    return isRun && "stored";
  }

  #storeUnder(key: Key, target: Access, into: Known, value: Known): void {
    this.evaluation.flow.store(into, key, value);
    // It passes over the accessors that `this` finds before those of the parent.
    if (isThroughSuper(target) && typeof key === "string")
      for (const object of objectsOf(into)) object.definesItself(key, false);
  }

  /** A store through `super` goes into `this`. */
  #storedIn(target: Access): Known {
    const { expression } = target;
    return isThroughSuper(target) ? this.evaluation.self(expression) : this.evaluation.expression(expression);
  }

  bind(symbol: ts.Symbol | undefined, { text }: ts.Identifier, value: Known): void {
    this.evaluation.names.bind(symbol, value);
    if (!symbol || !this.evaluation.isOwn(symbol)) this.evaluation.names.writeGlobal(text, value);
    // Inside `with`, the name may be a property.
    this.evaluation.flow.store(this.scopeObjects, text, value);
  }

  #bindPattern(pattern: ts.BindingPattern, value: Known): void {
    if (api.isArrayBindingPattern(pattern) && pattern.elements.every(api.isOmittedExpression))
      this.evaluation.flow.iterate(value, pattern);
    for (const element of pattern.elements) {
      if (!api.isBindingElement(element)) continue;
      const { propertyName, name, dotDotDotToken, initializer } = element;
      const part = api.isArrayBindingPattern(pattern)
        ? this.#elementPart(value, element, dotDotDotToken !== undefined)
        : this.#propertyPart(value, propertyName ?? (name as ts.Identifier), element, dotDotDotToken !== undefined);
      this.assign(name, this.orDefault(part, initializer));
    }
  }

  #assignArray({ elements }: ts.ArrayLiteralExpression, value: Known): void {
    if (elements.every(api.isOmittedExpression)) this.evaluation.flow.iterate(value, this.source);
    for (const element of elements) {
      if (api.isOmittedExpression(element)) continue;
      const isRest = api.isSpreadElement(element);
      this.assign(isRest ? element.expression : element, this.#elementPart(value, element, isRest));
    }
  }

  #assignObject({ properties }: ts.ObjectLiteralExpression, value: Known): void {
    for (const property of properties) {
      if (api.isShorthandPropertyAssignment(property)) {
        const part = this.#propertyPart(value, property.name, property, false);
        this.bind(
          this.evaluation.symbolOf(property.name),
          property.name,
          this.orDefault(part, property.objectAssignmentInitializer),
        );
      } else if (api.isPropertyAssignment(property))
        this.assign(property.initializer, this.#propertyPart(value, property.name, property, false));
      else if (api.isSpreadAssignment(property))
        this.assign(property.expression, this.#propertyPart(value, undefined, property, true));
    }
  }

  #elementPart(value: Known, at: ts.Node, isRest: boolean): Known {
    const elements = this.evaluation.flow.iterate(value, at);
    // A pattern may ask for more elements than there are.
    return isRest ? this.evaluation.flow.builtIns.array(at, elements) : join(elements, UNDEFINED);
  }

  #propertyPart(value: Known, name: ts.PropertyName | undefined, at: ts.Node, isRest: boolean): Known {
    if (isRest) {
      const rest = only(this.evaluation.newObject(at));
      this.evaluation.flow.builtIns.copy(value, rest, at);
      return rest;
    }
    const keys = api.isComputedPropertyName(name!)
      ? this.evaluation.keysOf(name.expression)
      : this.evaluation.nameKeys(name!);
    return this.evaluation.read(value, keys, at);
  }

  orDefault(value: Known, initializer: ts.Expression | undefined): Known {
    if (!initializer) return value;
    const given = keep(value, (type) => type !== "undefined");
    return value.types.has("undefined") || value.open ? join(given, this.evaluation.expression(initializer)) : given;
  }
}
