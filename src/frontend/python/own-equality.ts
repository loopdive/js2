// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `def __eq__(self, other: object)`: one method for an instance of the class and one for everything else. In the second
 * one each `isinstance(other, C)` is false, and what is left must not use `other`. Both return None for `NotImplemented`.
 */
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { eachStatement } from "./names.js";
import type { Annotation, ClassDefinition, Expression, FunctionDefinition, Node, Statement } from "./syntax.js";

/** No program can write this name. */
export const EQUALS_OTHERS = "_<equals others>";

/** `definition` with these methods in place of its own `__eq__`. */
export function withEquality(definition: ClassDefinition): ClassDefinition {
  const own = definition.methods.find(({ name, isWritten }) => name === "__eq__" && !isWritten);
  const isBool = own?.returns?.kind === "name" && own.returns.name === "bool";
  if (!isBool || own.parameters.length !== 2) return definition;
  return derived(definition, () => ({
    ...definition,
    methods: definition.methods.flatMap((each) => (each === own ? methodsOf(definition.name, own) : each)),
  }));
}

function methodsOf(className: string, own: FunctionDefinition): readonly FunctionDefinition[] {
  const [self, other] = own.parameters as [FunctionDefinition["parameters"][0], FunctionDefinition["parameters"][0]];
  const isForAll = other.annotation?.kind === "name" && other.annotation.name === "object";
  const canPass = uses(own.body, "NotImplemented");
  if (!isForAll && !canPass) return [own];
  if (canPass) requireAnswer(own);
  const returns: Annotation = { kind: "optional", type: own.returns!, position: own.position };
  const method: FunctionDefinition = {
    ...own,
    ...(canPass && { canPass, returns }),
    body: canPass ? (withNone(own.body) as readonly Statement[]) : own.body,
  };
  if (!isForAll) return [method];
  const type: Annotation = { kind: "name", name: className, position: other.position };
  const annotation: Annotation = { kind: "quoted", type, position: other.position };
  const ofClass = { ...method, parameters: [self, { ...other, annotation }] };
  const body = new Others(other.name, className).statements(method.body);
  if (uses(body, other.name)) return [ofClass];
  return [ofClass, { ...method, name: EQUALS_OTHERS, parameters: [self], body: structuredClone(body) }];
}

const isNode = (part: unknown): part is Record<string, unknown> => typeof part === "object" && part !== null;

function uses(part: unknown, name: string): boolean {
  if (!isNode(part)) return false;
  return (part.kind === "name" && part.name === name) || Object.values(part).some((each) => uses(each, name));
}

function withNone(part: unknown): unknown {
  if (Array.isArray(part)) return part.map(withNone);
  if (!isNode(part)) return part;
  if (part.kind === "name" && part.name === "NotImplemented") return { kind: "none", position: part.position };
  return Object.fromEntries(Object.entries(part).map(([key, value]) => [key, withNone(value)]));
}

/** None means `NotImplemented` from here on, so the program itself cannot return it. */
function requireAnswer({ body, position }: FunctionDefinition): void {
  const refuseNone = (at: Node): never => refuse("an __eq__ with NotImplemented has to return a value everywhere", at);
  eachStatement(body, (statement) => {
    if (statement.kind === "return" && (!statement.value || statement.value.kind === "none")) refuseNone(statement);
  });
  if (canEnd(body)) refuseNone({ position });
}

/** Whether the run can get behind `statements`, by their text. */
function canEnd(statements: readonly Statement[]): boolean {
  const last = statements.at(-1);
  if (last?.kind === "if") return canEnd(last.then) || canEnd(last.otherwise);
  return last?.kind !== "return" && last?.kind !== "raise";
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
