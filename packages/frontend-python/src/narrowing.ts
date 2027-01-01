// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a condition tells about the types of variables: `x is not None`, `isinstance(x, int)`. */
import { mixedType } from "./mixed-members.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import type { Fact } from "./known.js";
import { isInstance } from "./classes.js";
import { truthConstant } from "./constants.js";
import { isDict } from "./dictionaries.js";
import { isDeque } from "./deques.js";
import { refuse } from "./diagnostics.js";
import { isInstanceValue, isNotNone } from "./instances.js";
import { isAnyTuple } from "./long-tuples.js";
import { callOf } from "./loops.js";
import { isOptional, isOptionalValue, mapped, NONE, nothingOf, withoutNothing } from "./optionals.js";
import { isSet, isSetName } from "./sets.js";
import { MAPPING, SEQUENCE, type Expression, type ExpressionOf, type Node } from "./syntax.js";
import { isInt, isList, isScalar, keyOf, OBJECT, type ValueType } from "./types.js";
import { armsOf, eachArm, isUnionValue } from "./unions.js";

/** The facts about variables that hold where `condition` is `outcome`. */
export function factsWhere(body: PythonBody, condition: Expression, outcome: boolean): readonly Fact[] {
  switch (condition.kind) {
    case "not":
      return factsWhere(body, condition.operand, !outcome);
    case "and":
    case "or":
      // Both parts have this outcome, or it is not known which one.
      return (condition.kind === "and") === outcome
        ? [condition.left, condition.right].flatMap((each) => factsWhere(body, each, outcome))
        : [];
    case "name":
      return outcome ? notNone(body, condition) : [];
    case "comparison": {
      const [left, right, ...more] = condition.operands;
      const [operator] = condition.operators;
      const isEqual = operator === "is" || operator === "==";
      if (more.length || (!isEqual && operator !== "is not" && operator !== "!=") || isEqual === outcome) return [];
      if (right!.kind === "name" && isMemberOf(typeOfName(body, left!), right!.name))
        return [{ name: (left as ExpressionOf<"name">).name, isNot: right!.name }];
      const missing = nothingOf(body, right!);
      return missing === undefined ? [] : notNone(body, left!, missing);
    }
    case "call":
      return typeFacts(body, condition, outcome);
    default:
      return [];
  }
}

/** The type of the variable that `expression` names, if no other code changes it. */
const typeOfName = (body: PythonBody, expression: Expression): ValueType | undefined =>
  expression.kind === "name" && body.changesOnlyHere(expression.name) ? body.typeOf(expression.name) : undefined;

const isMemberOf = (type: ValueType | undefined, name: string): boolean =>
  type !== undefined &&
  armsOf(type).some((arm) => isInstance(arm) && arm.definition.enumeration?.members.includes(name));

/** `missing`: what the variable is not; absent for any nothing. */
function notNone(body: PythonBody, expression: Expression, missing?: string): readonly Fact[] {
  const type = typeOfName(body, expression);
  if (!type || !(isOptional(type) || isInstance(type))) return [];
  if (missing !== undefined && missing !== (isOptional(type) ? type.nothing : NONE)) return [];
  return [{ name: (expression as ExpressionOf<"name">).name, isNot: NONE }];
}

function typeFacts(body: PythonBody, condition: ExpressionOf<"call">, outcome: boolean): readonly Fact[] {
  const test = typeTest(body, condition);
  const type = test && typeOfName(body, test.value);
  // What an object is, only the run knows.
  if (!type || type === OBJECT) return [];
  const { name } = test.value as ExpressionOf<"name">;
  const arms = armsOf(type).filter((arm) => test.matches(arm) !== outcome);
  return [...((isOptional(type) || isInstance(type)) && outcome ? [NONE] : []), ...arms.map(keyOf)].map((isNot) => ({
    name,
    isNot,
  }));
}

/** A call of `isinstance`. */
interface TypeTest {
  readonly value: Expression;
  /** Whether each value of `type` is an instance of what the call asks for. */
  matches(type: ValueType): boolean;
}

export function typeTest(body: PythonBody, expression: Expression): TypeTest | undefined {
  const call = callOf(body, expression, "isinstance");
  if (!call) return undefined;
  const [value, asked, ...more] = call.args;
  if (!asked || more.length || call.keywords.length) refuse("isinstance takes a value and a type", call);
  const tests = (asked!.kind === "tuple" ? asked!.elements : [asked!]).map((each) => testOf(body, each));
  return { value: value!, matches: (type) => tests.some((test) => test(type)) };
}

function testOf(body: PythonBody, asked: Expression): TypeTest["matches"] {
  if (asked.kind !== "name") return refuse("isinstance is only supported with the names of types", asked);
  const { name } = asked;
  const type = body.module.class(name);
  if (type) {
    body.useOfModule(name, asked);
    return (other) => other === type;
  }
  if (name === SEQUENCE || name === MAPPING) return fitting(name, asked);
  if (!body.isOwnName(name)) {
    if (name === "int") return (other) => isInt(other) || other === "bool" || mixedType(other) === "int";
    if (isScalar(name)) return (other) => other === name || mixedType(other) === name;
    if (name === "list") return isList;
    if (name === "tuple") return isAnyTuple;
    if (name === "dict") return isDict;
    if (isSetName(name)) return (other) => isSet(other) && other.name === name;
  }
  return refuse(`isinstance with '${name}' is not supported`, asked);
}

/** What a pattern with brackets or braces fits. */
const fitting =
  (kind: typeof SEQUENCE | typeof MAPPING, at: Node): TypeTest["matches"] =>
  (type) => {
    if (isDeque(type)) return refuse("a pattern for a deque is not supported", at);
    return kind === MAPPING ? isDict(type) : isList(type) || isAnyTuple(type);
  };

/** Whether `value` is of a type that `matches`. */
export function isOfType(body: PythonBody, value: PythonValue, matches: TypeTest["matches"]): IrValueId {
  const no = (): IrValueId => truthConstant(body, false).id;
  const test = (inside: PythonValue): IrValueId => isOfType(body, inside, matches);
  if (isOptionalValue(value)) return mapped(body, value, "bool", test, no).id;
  if (isUnionValue(value)) return eachArm(body, value, "bool", test).id;
  if (!matches(value.type)) return no();
  return isInstanceValue(value) ? isNotNone(body, value) : truthConstant(body, true).id;
}

/** Whether the test `condition` of a variable is the same in every run, by what is known about its type. */
export function decidedTest(body: PythonBody, condition: ExpressionOf<"call">): boolean | undefined {
  const test = typeTest(body, condition);
  if (test?.value.kind !== "name") return undefined;
  const { name } = test.value;
  const type = body.knownType(name);
  if (!type || type === OBJECT || isOptional(type)) return undefined;
  body.read(name, test.value);
  const [first, ...others] = body.possibleTypes(name).map(test.matches);
  // An instance outside of a union can be None.
  if (first === undefined || others.some((other) => other !== first) || (first && isInstance(body.typeOf(name)!)))
    return undefined;
  return first;
}
