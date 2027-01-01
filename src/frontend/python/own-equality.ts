// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `def __eq__(self, other: object)`: one method for an instance of the class and one for everything else. In the second
 * one each `isinstance(other, C)` is false, and what is left must not use `other`. Both give None for `NotImplemented`.
 */
import { derived } from "./derived.js";
import type { Annotation, ClassDefinition, Expression, FunctionDefinition, Statement } from "./syntax.js";

/** No program can write this name. */
export const EQUALS_OTHERS = "_<equals others>";

/** `definition` with these methods in place of its own `__eq__`. */
export function withEquality(definition: ClassDefinition): ClassDefinition {
  const own = definition.methods.find(({ name, isWritten }) => name === "__eq__" && !isWritten);
  if (!own || own.parameters.length !== 2 || !isNamed(own.returns, "bool")) return definition;
  return derived(definition, () => ({
    ...definition,
    methods: definition.methods.flatMap((each) => (each === own ? methodsOf(definition.name, own) : each)),
  }));
}

const withoutQuotes = (type: Annotation | undefined): Annotation | undefined =>
  type?.kind === "quoted" ? type.type : type;

function isNamed(given: Annotation | undefined, name: string): boolean {
  const type = withoutQuotes(given);
  return type?.kind === "name" && type.name === name;
}

function methodsOf(className: string, own: FunctionDefinition): readonly FunctionDefinition[] {
  const [self, other] = own.parameters as [FunctionDefinition["parameters"][0], FunctionDefinition["parameters"][0]];
  const isForAll = isNamed(other.annotation, "object");
  const canPass = uses(own.body, "NotImplemented");
  if (!isForAll && !canPass) return [own];
  const returns: Annotation = { kind: "optional", type: withoutQuotes(own.returns)!, position: own.position };
  const method: FunctionDefinition = {
    ...own,
    ...(canPass && { canPass, returns }),
  };
  if (!isForAll) return [method];
  const type: Annotation = { kind: "name", name: className, position: other.position };
  const annotation: Annotation = { kind: "quoted", type, position: other.position };
  const ofClass = { ...method, parameters: [self, { ...other, annotation }] };
  const body = new Others(other.name, className).statements(method.body);
  if (uses(body, other.name)) return [ofClass];
  return [ofClass, { ...method, name: EQUALS_OTHERS, parameters: [self], body: structuredClone(body) }];
}

/** Whether `name` stands anywhere in `part`, also where a statement or a `lambda` gives it a value. */
function uses(part: unknown, name: string): boolean {
  if (typeof part !== "object" || part === null) return part === name;
  const { kind, object } = part as { readonly kind?: string; readonly object?: unknown };
  if (kind === "str") return false;
  return kind === "attribute" ? uses(object, name) : Object.values(part).some((each) => uses(each, name));
}

/** The code for a value that is no instance of the class. */
class Others {
  constructor(
    private readonly other: string,
    private readonly className: string,
  ) {}

  statements(statements: readonly Statement[]): readonly Statement[] {
    const kept: Statement[] = [];
    for (const statement of statements) {
      kept.push(...this.statement(statement));
      const last = kept.at(-1);
      if (last?.kind === "return" || last?.kind === "raise") break;
    }
    return kept;
  }

  private statement(statement: Statement): readonly Statement[] {
    if (statement.kind === "return" && statement.value)
      return [{ ...statement, value: this.expression(statement.value) }];
    if (statement.kind !== "if") return [statement];
    const condition = this.expression(statement.condition);
    const [then, otherwise] = [this.statements(statement.then), this.statements(statement.otherwise)];
    if (condition.kind === "bool") return condition.value ? then : otherwise;
    return [{ ...statement, condition, then, otherwise }];
  }

  private expression(expression: Expression): Expression {
    const { position } = expression;
    if (this.isTest(expression)) return { kind: "bool", value: false, position };
    switch (expression.kind) {
      case "not": {
        const operand = this.expression(expression.operand);
        return operand.kind === "bool" ? { kind: "bool", value: !operand.value, position } : { ...expression, operand };
      }
      case "and":
      case "or": {
        const [left, right] = [this.expression(expression.left), this.expression(expression.right)];
        if (left.kind === "bool") return left.value === (expression.kind === "and") ? right : left;
        return { ...expression, left, right };
      }
      case "conditional": {
        const condition = this.expression(expression.condition);
        const [whenTrue, whenFalse] = [this.expression(expression.whenTrue), this.expression(expression.whenFalse)];
        if (condition.kind === "bool") return condition.value ? whenTrue : whenFalse;
        return { ...expression, condition, whenTrue, whenFalse };
      }
      default:
        return expression;
    }
  }

  private isTest(expression: Expression): boolean {
    if (expression.kind !== "call" || expression.callee.kind !== "name") return false;
    const { callee, args } = expression;
    const isNamed = (index: number, name: string): boolean => {
      const arg = args[index];
      return arg?.kind === "name" && arg.name === name;
    };
    return callee.name === "isinstance" && args.length === 2 && isNamed(0, this.other) && isNamed(1, this.className);
  }
}
