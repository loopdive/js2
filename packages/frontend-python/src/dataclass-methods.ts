// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The syntax of the methods that Python writes for a `@dataclass`. */
import type {
  Annotation,
  ClassDefinition,
  Declaration,
  Expression,
  ExpressionOf,
  FunctionDefinition,
  Node,
  Parameter,
  Statement,
} from "./syntax.js";

export const ORDERS = { __lt__: "<", __le__: "<=", __gt__: ">", __ge__: ">=" } as const;

/** The syntax of the methods of one class. */
export class ClassCode {
  readonly className: string;
  readonly position: Node["position"];
  /** A field can have the name `self`. */
  readonly self = "<self>";

  constructor({ name, position }: ClassDefinition) {
    this.className = name;
    this.position = position;
  }

  name(name: string, { position }: Node = this): ExpressionOf<"name"> {
    return { kind: "name", name, position };
  }

  call(name: string, position: Node["position"]): ExpressionOf<"call"> {
    return { kind: "call", callee: this.name(name, { position }), args: [], keywords: [], position };
  }

  private field(object: string, { name, position }: Declaration): Expression {
    return { kind: "attribute", object: this.name(object), name, position };
  }

  private truth(value: boolean): Expression {
    return { kind: "bool", value, position: this.position };
  }

  private type(name: string): Annotation {
    return { kind: "name", name, position: this.position };
  }

  instance(name = this.self): Parameter {
    const { position } = this;
    // Python does not evaluate the name of a class inside of it.
    const annotation: Annotation = { kind: "quoted", type: this.type(this.className), position };
    return { name, annotation, standard: undefined, position };
  }

  answer(value: Expression): Statement {
    return { kind: "return", value, position: value.position };
  }

  assign(self: string, field: Declaration, value: Expression): Statement {
    const { position } = field;
    return { kind: "assign", target: this.field(self, field), annotation: undefined, value, position };
  }

  run(self: string, method: string, { position }: Node): Statement {
    const callee: Expression = { kind: "attribute", object: this.name(self), name: method, position };
    return { kind: "expression", value: { kind: "call", callee, args: [], keywords: [], position }, position };
  }

  method(
    name: string,
    parameters: readonly Parameter[],
    returns: Annotation,
    body: readonly Statement[],
  ): FunctionDefinition {
    return { kind: "function", name, parameters, returns, body, position: this.position };
  }

  /** One that is only a part of the program if that uses it: a field can have no text and no order. */
  private written(
    name: string,
    parameters: readonly Parameter[],
    returns: string,
    body: readonly Statement[],
  ): FunctionDefinition {
    return { ...this.method(name, parameters, this.type(returns), body), isWritten: true };
  }

  text(fields: readonly Declaration[]): FunctionDefinition {
    const { position } = this;
    const constant = (value: string): Expression => ({ kind: "str", value, position });
    const parts = fields.flatMap((field, index): Expression[] => [
      constant(`${index ? ", " : ""}${field.name}=`),
      {
        kind: "formatted",
        value: this.field(this.self, field),
        conversion: "r",
        spec: { kind: "format", parts: [], position },
        position,
      },
    ]);
    const value: Expression = {
      kind: "format",
      parts: [constant(`${this.className}(`), ...parts, constant(")")],
      position,
    };
    return this.written("__repr__", [this.instance()], "str", [this.answer(value)]);
  }

  equality(fields: readonly Declaration[]): FunctionDefinition {
    const { position } = this;
    const other = "other";
    const is = (value: Expression): Expression => ({
      kind: "comparison",
      operands: [this.name(other), value],
      operators: ["is"],
      position,
    });
    const when = (condition: Expression, answer: boolean): Statement => ({
      kind: "if",
      condition,
      then: [this.answer(this.truth(answer))],
      otherwise: [],
      position,
    });
    const same = fields
      .map(
        (field): Expression => ({
          kind: "comparison",
          operands: [this.field(this.self, field), this.field(other, field)],
          operators: ["=="],
          position,
        }),
      )
      .reduce<Expression | undefined>(
        (left, right) => (left ? { kind: "and", left, right, position } : right),
        undefined,
      );
    return this.comparison("__eq__", other, [
      when(is(this.name(this.self)), true),
      when(is({ kind: "none", position }), false),
      this.answer(same ?? this.truth(true)),
    ]);
  }

  order(method: keyof typeof ORDERS, fields: readonly Declaration[]): FunctionDefinition {
    const operator = ORDERS[method];
    const { position } = this;
    const other = "other";
    const all = (object: string): Expression => ({
      kind: "tuple",
      elements: fields.map((field) => this.field(object, field)),
      position,
    });
    const value: Expression = fields.length
      ? { kind: "comparison", operands: [all(this.self), all(other)], operators: [operator], position }
      : this.truth(operator.length === 2);
    return this.comparison(method, other, [this.answer(value)]);
  }

  private comparison(name: string, other: string, body: readonly Statement[]): FunctionDefinition {
    return this.written(name, [this.instance(), this.instance(other)], "bool", body);
  }
}
