// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Where an assignment or a declaration puts its value: into names, properties and the parts of patterns.
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import type { Evaluation } from "./evaluation.js";
import { join, keep, type Known, only, UNDEFINED } from "./known.js";
import { Cell } from "./objects.js";

export class Stores {
  /** The objects of every `with`. */
  readonly scopeObjects = new Cell();

  constructor(
    private readonly evaluation: Evaluation,
    private readonly source: ts.SourceFile,
  ) {}

  assign(target: ts.Expression | ts.BindingName, value: Known): void {
    if (ts.isObjectBindingPattern(target) || ts.isArrayBindingPattern(target)) this.#bindPattern(target, value);
    if (!ts.isExpression(target)) return;
    const node = skipOuterExpressions(target);
    if (ts.isIdentifier(node)) this.bind(this.evaluation.symbolOf(node), node, value);
    else if (ts.isPropertyAccessExpression(node))
      this.evaluation.flow.store(this.#storedIn(node), node.name.text, value);
    else if (ts.isElementAccessExpression(node)) {
      const object = this.#storedIn(node);
      for (const key of this.evaluation.keysOf(node.argumentExpression)) this.evaluation.flow.store(object, key, value);
    } else if (ts.isObjectLiteralExpression(node)) this.#assignObject(node, value);
    else if (ts.isArrayLiteralExpression(node)) this.#assignArray(node, value);
    else if (ts.isBinaryExpression(node)) this.assign(node.left, this.orDefault(value, node.right));
  }

  /** A store through `super` goes into `this`. */
  #storedIn({ expression }: ts.PropertyAccessExpression | ts.ElementAccessExpression): Known {
    return expression.kind === ts.SyntaxKind.SuperKeyword
      ? this.evaluation.self(expression)
      : this.evaluation.expression(expression);
  }

  bind(symbol: ts.Symbol | undefined, { text }: ts.Identifier, value: Known): void {
    this.evaluation.names.bind(symbol, value);
    if (!symbol || !this.evaluation.isOwn(symbol)) this.evaluation.names.writeGlobal(text, value);
    // Inside `with`, the name may be a property.
    this.evaluation.flow.store(this.scopeObjects, text, value);
  }

  #bindPattern(pattern: ts.BindingPattern, value: Known): void {
    if (ts.isArrayBindingPattern(pattern) && pattern.elements.every(ts.isOmittedExpression))
      this.evaluation.flow.iterate(value, pattern);
    for (const element of pattern.elements) {
      if (!ts.isBindingElement(element)) continue;
      const { propertyName, name, dotDotDotToken, initializer } = element;
      const part = ts.isArrayBindingPattern(pattern)
        ? this.#elementPart(value, element, dotDotDotToken !== undefined)
        : this.#propertyPart(value, propertyName ?? (name as ts.Identifier), element, dotDotDotToken !== undefined);
      this.assign(name, this.orDefault(part, initializer));
    }
  }

  #assignArray({ elements }: ts.ArrayLiteralExpression, value: Known): void {
    if (elements.every(ts.isOmittedExpression)) this.evaluation.flow.iterate(value, this.source);
    for (const element of elements) {
      if (ts.isOmittedExpression(element)) continue;
      const isRest = ts.isSpreadElement(element);
      this.assign(isRest ? element.expression : element, this.#elementPart(value, element, isRest));
    }
  }

  #assignObject({ properties }: ts.ObjectLiteralExpression, value: Known): void {
    for (const property of properties) {
      if (ts.isShorthandPropertyAssignment(property)) {
        const part = this.#propertyPart(value, property.name, property, false);
        this.bind(
          this.evaluation.symbolOf(property.name),
          property.name,
          this.orDefault(part, property.objectAssignmentInitializer),
        );
      } else if (ts.isPropertyAssignment(property))
        this.assign(property.initializer, this.#propertyPart(value, property.name, property, false));
      else if (ts.isSpreadAssignment(property))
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
    return this.evaluation.read(value, this.evaluation.nameKeys(name!), at);
  }

  orDefault(value: Known, initializer: ts.Expression | undefined): Known {
    if (!initializer) return value;
    const given = keep(value, (type) => type !== "undefined");
    return value.types.has("undefined") || value.open ? join(given, this.evaluation.expression(initializer)) : given;
  }
}
