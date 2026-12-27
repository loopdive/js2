// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads the code of a function, or that of the module itself, for what it says about the types. */
import { namesIn } from "../names.js";
import type { Expression, ExpressionOf, FunctionDefinition, Node, Statement, StatementOf } from "../syntax.js";
import { type FunctionTerms, type ModuleTerms, variablesOf } from "./module-terms.js";
import type { Rules } from "./rules.js";
import { FUNCTIONS, type Signature, TEXT_METHODS } from "./signatures.js";
import {
  BOOL,
  FLOAT,
  INT,
  isOpen,
  isScalar,
  listOf,
  markNumber,
  markOptional,
  type Open,
  resolve,
  STR,
  type Term,
  termOf,
  unify,
} from "./terms.js";

type Arguments = Pick<ExpressionOf<"call">, "args" | "keywords">;

/** An assignment that needs an annotation, since its value does not tell the type: an empty list or None. */
export interface Untold {
  readonly statement: StatementOf<"assign">;
  readonly type: Term;
}

export class Flow {
  private readonly locals: Map<string, Open>;
  private readonly globals: ReadonlySet<string>;
  /** The variables that an assignment above has given a type. */
  private readonly assigned = new Set<string>();

  constructor(
    private readonly module: ModuleTerms,
    private readonly rules: Rules,
    private readonly untold: Untold[],
    /** Absent for the module's own code. */
    private readonly owner?: FunctionTerms,
  ) {
    const { definition, parameters = [] } = owner ?? {};
    this.locals = new Map(owner ? variablesOf(definition!.body, rules) : module.variables);
    this.globals = new Set((definition?.body ?? []).flatMap((each) => (each.kind === "global" ? each.names : [])));
    definition?.parameters.forEach(({ name, standard }, index) => {
      const own = this.locals.get(name) ?? rules.open();
      unify(own, parameters[index]!);
      this.locals.set(name, own);
      this.assigned.add(name);
      if (standard) this.give(parameters[index]!, standard);
    });
  }

  statements(statements: readonly Statement[]): void {
    for (const statement of statements) this.statement(statement);
  }

  private statement(statement: Statement): void {
    switch (statement.kind) {
      case "function":
      case "class":
        return;
      case "assign":
        for (const target of [statement.target, ...(statement.also ?? [])]) this.assignment(statement, target);
        return;
      case "declaration":
        if (statement.target.kind === "name") unify(this.variable(statement.target.name), termOf(statement.annotation));
        return;
      case "augmented": {
        const { target, operator, value } = statement;
        const old = this.typeOf(target);
        this.rules.assignAgain(old, this.rules.arithmetic(operator, old, this.typeOf(value)));
        return;
      }
      case "for":
        this.assign(statement.target, this.rules.elementOf(this.typeOf(statement.iterable)));
        this.statements(statement.body);
        this.statements(statement.otherwise);
        return;
      case "return":
        if (this.owner && !this.owner.definition.isGenerator) this.returned(this.owner, statement.value);
        return;
      default:
        this.inside(statement);
    }
  }

  private returned({ returns, definition }: FunctionTerms, value: Expression | undefined): void {
    if (value) this.give(returns, value);
    else if (returnsValue(definition)) markOptional(returns);
  }

  /** The statements and expressions in a node that says nothing by itself. */
  private inside(node: object): void {
    for (const each of Object.values(node).flat()) {
      if (typeof each !== "object" || each === null) continue;
      if (isStatement(each)) this.statement(each);
      else if (isExpression(each)) this.typeOf(each);
      else this.inside(each);
    }
  }

  private assignment(statement: StatementOf<"assign">, target: Expression): void {
    const { value, annotation } = statement;
    if (annotation) {
      this.typeOf(value);
      this.assign(target, termOf(annotation));
      return;
    }
    if (target.kind === "tuple" && value.kind === "tuple" && target.elements.length === value.elements.length) {
      const types = value.elements.map((each) => this.typeOf(each));
      target.elements.forEach((each, index) => this.assign(each, types[index]!));
      return;
    }
    const isFirst = target.kind !== "name" || !this.assigned.has(target.name);
    const isUntold = value.kind === "none" || (value.kind === "list" && value.elements.length === 0);
    if (isUntold && isFirst && target.kind !== "index") this.untold.push({ statement, type: this.typeOf(target) });
    if (value.kind === "none") {
      markOptional(this.typeOf(target));
      if (target.kind === "name") this.assigned.add(target.name);
    } else this.assign(target, this.typeOf(value));
  }

  /** The first value of a variable is what gives it its type. */
  private assign(target: Expression, type: Term): void {
    if (target.kind === "tuple" || target.kind === "list") {
      const elements = target.elements.map(() => this.rules.open());
      target.elements.forEach((each, index) => this.assign(each, elements[index]!));
      unify(type, { kind: "tuple", elements });
    } else if (target.kind === "name" && !this.assigned.has(target.name)) {
      this.assigned.add(target.name);
      unify(this.variable(target.name), type);
    } else this.rules.assignAgain(this.typeOf(target), type);
  }

  private variable(name: string): Term {
    const variables = this.globals.has(name) || !this.locals.has(name) ? this.module.variables : this.locals;
    return variables.get(name) ?? this.rules.open();
  }

  /** `place` gets the value of `expression`. */
  private give(place: Term, expression: Expression): void {
    if (expression.kind === "none") markOptional(place);
    else unify(place, this.typeOf(expression));
  }

  private typeOf(expression: Expression): Term {
    switch (expression.kind) {
      case "int":
        return INT;
      case "float":
        return FLOAT;
      case "bool":
        return BOOL;
      case "str":
        return STR;
      case "format":
        this.inside(expression.parts);
        return STR;
      case "name":
        return this.variable(expression.name);
      case "list":
        return listOf(this.common(expression.elements));
      case "tuple":
        return { kind: "tuple", elements: expression.elements.map((each) => this.typeOf(each)) };
      case "negate":
      case "plus": {
        const type = this.typeOf(expression.operand);
        markNumber(type);
        return type;
      }
      case "not":
        this.typeOf(expression.operand);
        return BOOL;
      case "arithmetic":
        return this.rules.arithmetic(expression.operator, this.typeOf(expression.left), this.typeOf(expression.right));
      case "and":
      case "or":
        return this.common([expression.left, expression.right]);
      case "conditional":
        this.typeOf(expression.condition);
        return this.common([expression.whenTrue, expression.whenFalse]);
      case "comparison":
        this.comparison(expression);
        return BOOL;
      case "attribute":
        return this.attribute(expression);
      case "index":
        return this.index(expression);
      case "comprehension":
        return this.comprehension(expression);
      case "call":
        return this.call(expression);
      case "yield":
        if (this.owner && expression.value && !expression.isFrom) this.give(this.owner.returns, expression.value);
        return this.rules.open();
      case "lambda":
        return this.rules.open();
      default:
        this.inside(expression);
        return this.rules.open();
    }
  }

  /** The type that all of `expressions` have. */
  private common(expressions: readonly Expression[]): Term {
    const type = this.rules.open();
    for (const each of expressions) this.give(type, each);
    return type;
  }

  private comparison({ operands, operators }: ExpressionOf<"comparison">): void {
    const types = operands.map((each) => this.typeOf(each));
    operators.forEach((operator, index) => {
      const [left, right] = [types[index]!, types[index + 1]!];
      if (operator === "in" || operator === "not in") {
        const { kind } = operands[index + 1]!;
        if (kind === "str" || kind === "list") unify(left, this.rules.elementOf(right));
      } else if (operator !== "is" && operator !== "is not") this.rules.comparable(left, right);
    });
  }

  private attribute({ object, name }: ExpressionOf<"attribute">): Term {
    if (this.isModule(object)) return ["pi", "e", "tau", "inf", "nan"].includes(name) ? FLOAT : this.rules.open();
    return this.classOf(this.typeOf(object), name)?.fields.get(name) ?? this.rules.open();
  }

  /** The class of `object`, from which the code takes the member `name`. */
  private classOf(object: Term, name: string) {
    const only = this.module.classWith(name);
    if (isOpen(object) && only) unify(object, { kind: "instance", name: only });
    const type = resolve(object);
    return "kind" in type && type.kind === "instance" ? this.module.classes.get(type.name) : undefined;
  }

  private index({ object, index }: ExpressionOf<"index">): Term {
    const type = this.typeOf(object);
    if (index.kind === "slice") {
      for (const bound of [index.start, index.stop, index.step]) if (bound) unify(this.typeOf(bound), INT);
      return type;
    }
    unify(this.typeOf(index), INT);
    return this.rules.elementOf(type);
  }

  private comprehension({ result, key, element, clauses }: ExpressionOf<"comprehension">): Term {
    const outside = new Map(this.locals);
    const given = new Set(this.assigned);
    for (const { target, iterable, conditions } of clauses) {
      const type = this.rules.elementOf(this.typeOf(iterable));
      for (const name of namesIn(target)) {
        this.locals.set(name, this.rules.open());
        this.assigned.delete(name);
      }
      this.assign(target, type);
      this.inside(conditions);
    }
    if (key) this.typeOf(key);
    const type = this.typeOf(element);
    for (const name of clauses.flatMap(({ target }) => namesIn(target))) {
      const variable = outside.get(name);
      if (variable) this.locals.set(name, variable);
      else this.locals.delete(name);
      if (given.has(name)) this.assigned.add(name);
      else this.assigned.delete(name);
    }
    return result === "list" || result === "generator" ? listOf(type) : this.rules.open();
  }

  private isModule(object: Expression): object is ExpressionOf<"name"> {
    return object.kind === "name" && !this.locals.has(object.name) && this.module.imported.has(object.name);
  }

  private call(call: ExpressionOf<"call">): Term {
    const { callee } = call;
    if (callee.kind === "attribute" && !this.isModule(callee.object)) return this.method(callee, call);
    const name = this.nameOf(callee);
    const found = name === undefined ? undefined : this.module.functions.get(name);
    if (found) {
      this.pass(found, call, 0);
      return this.resultOf(found);
    }
    const made = name === undefined ? undefined : this.module.classes.get(name);
    if (made) {
      const initializer = made.methods.get("__init__");
      if (initializer) this.pass(initializer, call, 1);
      return { kind: "instance", name: name! };
    }
    return this.builtin(name, call);
  }

  /** The name of the called function, with its module in front. */
  private nameOf(callee: Expression): string | undefined {
    if (callee.kind === "attribute" && this.isModule(callee.object))
      return `${this.module.imported.get(callee.object.name)}.${callee.name}`;
    if (callee.kind !== "name" || this.locals.has(callee.name)) return undefined;
    return this.module.functions.has(callee.name) || this.module.classes.has(callee.name)
      ? callee.name
      : (this.module.imported.get(callee.name) ?? callee.name);
  }

  private pass({ definition, parameters }: FunctionTerms, { args, keywords }: Arguments, first: number): void {
    args.forEach((arg, index) => {
      const place = parameters[first + index];
      if (place) this.give(place, arg);
    });
    for (const { name, value } of keywords) {
      const place = parameters[definition.parameters.findIndex((parameter) => parameter.name === name)];
      if (place) this.give(place, value);
    }
  }

  private resultOf({ definition, returns }: FunctionTerms): Term {
    return definition.isGenerator ? listOf(returns) : returns;
  }

  private builtin(name: string | undefined, { args, keywords }: Arguments): Term {
    const types = args.map((arg) => this.typeOf(arg));
    this.inside(keywords);
    const [first] = types;
    const signature = name === undefined ? undefined : FUNCTIONS.get(name);
    if (signature) return passTo(signature, types);
    if (!first) return this.rules.open();
    switch (name) {
      case "abs":
        markNumber(first);
        return first;
      case "min":
      case "max":
        if (types.length === 1) return this.rules.elementOf(first);
        for (const type of types.slice(1)) unify(first, type);
        return first;
      case "sum": {
        const element = this.rules.elementOf(first);
        markNumber(element);
        return element;
      }
      case "round":
        markNumber(first);
        return types.length === 1 ? INT : FLOAT;
      case "sorted":
      case "list":
      case "reversed":
        return listOf(this.rules.elementOf(first));
      case "enumerate":
        return listOf({ kind: "tuple", elements: [INT, this.rules.elementOf(first)] });
      case "zip":
        return listOf({ kind: "tuple", elements: types.map((type) => this.rules.elementOf(type)) });
      default:
        return this.rules.open();
    }
  }

  private method({ object, name }: ExpressionOf<"attribute">, call: Arguments): Term {
    const type = this.typeOf(object);
    const method = this.classOf(type, name)?.methods.get(name);
    if (method) {
      this.pass(method, call, 1);
      return this.resultOf(method);
    }
    const types = call.args.map((arg) => this.typeOf(arg));
    this.inside(call.keywords);
    const ofText = TEXT_METHODS.get(name);
    if (ofText && (isOpen(type) || isScalar(type, "str"))) {
      unify(type, STR);
      return passTo(ofText, types);
    }
    return this.listMethod(type, name, types);
  }

  private listMethod(list: Term, name: string, args: readonly Term[]): Term {
    const element = this.rules.open();
    switch (name) {
      case "append":
      case "insert":
        unify(list, listOf(element));
        if (args.length) unify(element, args.at(-1)!);
        break;
      case "extend":
        unify(list, listOf(element));
        if (args[0]) unify(element, this.rules.elementOf(args[0]));
        break;
      case "sort":
      case "reverse":
        unify(list, listOf(element));
        break;
      case "pop":
        if (args[0]) unify(args[0], INT);
        return args.length > 1 ? element : this.rules.elementOf(list);
      case "copy":
        return list;
      case "index":
      case "count":
        return INT;
    }
    return element;
  }
}

/** Whether the code of a function returns more than None. */
export const returnsValue = ({ body }: FunctionDefinition): boolean => {
  const isValue = (code: unknown): boolean => {
    if (typeof code !== "object" || code === null) return false;
    const { kind, value } = code as { kind?: string; value?: Expression };
    if (kind === "function" || kind === "class" || kind === "lambda") return false;
    return kind === "return" ? !!value && value.kind !== "none" : Object.values(code).some(isValue);
  };
  return isValue(body);
};

function passTo({ parameters, returns }: Signature, types: readonly Term[]): Term {
  types.forEach((type, index) => {
    const parameter = parameters[index];
    if (parameter === "number") markNumber(type);
    else if (parameter) unify(type, parameter);
  });
  return returns;
}

const STATEMENTS: ReadonlySet<string> = new Set<Statement["kind"]>([
  "function",
  "class",
  "expression",
  "assign",
  "declaration",
  "augmented",
  "if",
  "while",
  "for",
  "return",
  "raise",
  "try",
  "global",
  "nonlocal",
  "assert",
  "with",
  "delete",
  "import",
  "from",
  "future",
  "break",
  "continue",
  "pass",
]);
const isStatement = (node: object): node is Statement => "kind" in node && STATEMENTS.has(node.kind as string);
const isExpression = (node: object): node is Expression => "kind" in node && "position" in (node as Partial<Node>);
