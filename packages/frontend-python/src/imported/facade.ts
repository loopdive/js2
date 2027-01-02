// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The TypeScript module that stands for an imported Python module: its exports, with the checks and copies at the
 * border. Its own names begin with `$`, which no Python name does, and hold a Python name only at their end, after `_`;
 * what is numbered instead has another `$` there.
 */
import { type InstanceType, isInstance } from "../classes.js";
import type { NumberArrays } from "@loopdive/js2-core/ir/arrays/number-arrays.js";
import type { PythonCode } from "../code.js";
import { refuse } from "../diagnostics.js";
import { writtenMember } from "../member-names.js";
import type { FunctionSignature, PythonFunction } from "../module.js";
import type { Annotation, Definition, Expression, ExpressionOf, ImportedNames } from "../syntax.js";
import { isList, type ListType, type ResultType, type ScalarType, type ValueType } from "../types.js";
import { type BorderType, Entries, type Entry, isPython } from "./entries.js";
import type { Exit } from "./exits.js";
import { ListOwnership } from "./ownership.js";

/** Throws a Python exception as an `Error` with its name and message. */
export const RAISE = "$raise";
/** The function that JavaScript code calls for a value that Python does not take. */
export const FAIL = "$fail";
/** Runs the module's own Python code. */
export const START = "$start";

export interface Facade {
  readonly text: string;
  readonly entries: readonly Entry[];
}

/** A TypeScript file that the module imports from. */
export interface ImportedFile extends Pick<ImportedNames, "names"> {
  readonly specifier: string;
  readonly definitions: readonly Definition[];
}

const SCALARS: Readonly<Record<ScalarType, { readonly type: string; readonly condition: string }>> = {
  float: { type: "number", condition: `typeof v === "number"` },
  int: {
    type: "number",
    condition: `typeof v === "number" && v % 1 === 0 && v <= 9007199254740991 && v >= -9007199254740991`,
  },
  bool: { type: "boolean", condition: `typeof v === "boolean"` },
  str: { type: "string", condition: `typeof v === "string" && $isPlain(v)` },
};

const FAILURE = `function ${FAIL}(what: string): never {
  throw new TypeError(what);
}`;
const THROW = `function ${RAISE}(name: any, message: any): any {
  const error = new Error(message);
  error.name = name;
  throw error;
}`;
/** Whether every character of Python is one unit of the text. */
const IS_PLAIN = `function $isPlain(text: string): boolean {
  for (let i = 0; i < text.length; i++) if ((text.charCodeAt(i) & 0xf800) === 0xd800) return false;
  return true;
}`;
/** The instance that the next call of its class's constructor stands for. */
const ADOPTED = "let $adopted: any = null;";
/** For the places of the entries: a number that no analysis knows, and what the instances hold. */
const UNKNOWNS = "let $some = 0;\nlet $held: any = null;";

const isPublic = (name: string): boolean => !name.startsWith("_");
/** Whether values of `type` have a counterpart in TypeScript; an exception has none that Python can keep. */
function canCross(type: ResultType): boolean {
  if (typeof type === "string") return true;
  if (isList(type)) return type.element !== "bool" && canCross(type.element);
  return isInstance(type) && !type.module.isPrelude;
}
const canBeCalled = ({ parameters, returns }: PythonFunction): boolean => [...parameters, returns].every(canCross);
const takesNone = (annotation: Annotation): boolean =>
  annotation.kind === "optional" || (annotation.kind === "quoted" && takesNone(annotation.type));
const elementOf = (annotation: Annotation): Annotation | undefined =>
  annotation.kind === "quoted"
    ? elementOf(annotation.type)
    : annotation.kind === "list"
      ? annotation.element
      : undefined;

/** Calls all that Python calls, for the analyses of the JavaScript: any entry can run Python code that does. */
export const EXITS = "$exits";

/** `code` is translated, and `exits` are what it uses of `files`. */
export function facadeOf(
  code: PythonCode,
  exits: readonly Exit[],
  files: readonly ImportedFile[],
  numberArrays?: NumberArrays,
): Facade {
  const entries = new Entries(code, numberArrays);
  return {
    text: new FacadeText(code, entries, exits).text(files),
    entries: entries.all,
  };
}

class FacadeText {
  private readonly parts: string[] = [];
  /** The functions that carry values over the border, by name. */
  private readonly carriers = new Set<string>();
  private readonly listTypes: ListType[] = [];
  private readonly exports: string[] = [];
  private readonly ownership: ListOwnership;

  constructor(
    private readonly code: PythonCode,
    private readonly entries: Entries,
    private readonly exits: readonly Exit[],
  ) {
    this.ownership = new ListOwnership(code.module);
  }

  text(files: readonly ImportedFile[]): string {
    const { module } = this.code;
    const variables: string[] = [];
    for (const name of module.defined) {
      const definition = module.definition(name)!;
      if (definition.kind === "class") {
        if (definition.enumeration) refuse("an enum in a file that TypeScript imports is not supported", definition);
        const type = module.class(name)!;
        if (type.isForeign) this.foreignClassText(name, type);
        else this.classText(name, type);
      } else if (!definition.foreign && isPublic(name) && !name.includes(".")) {
        const callee = module.function(name)!;
        if (canBeCalled(callee)) this.functionText(callee);
      }
    }
    for (const exit of this.exits) this.exitText(exit);
    const { changedByFunctions } = module;
    for (const name of module.assigned) {
      const variable = module.variable(name);
      if (!variable || !isPublic(name) || changedByFunctions.has(name) || !this.code.isBoundAfterStart(name)) continue;
      if (!canCross(variable.type)) continue;
      const value = this.outward(variable.type, `${this.entries.variable(name)}()`);
      variables.push(`const $_${name}: ${this.typeText(variable.type, undefined)} = ${value};`);
      this.exports.push(name);
    }
    const stubs = [{ name: START, parameters: [], returns: "None" as const }, ...this.entries.all];
    const names = this.exports.map((name) => `$_${name} as ${name}`);
    return [
      ...files.map(importText),
      FAILURE,
      THROW,
      ADOPTED,
      UNKNOWNS,
      ...stubs.map((entry) => stub(entry)),
      exitsText(this.exits),
      ...this.parts,
      `${START}();`,
      ...variables,
      `export { ${names.join(", ")} };`,
      "",
    ].join("\n");
  }

  private functionText(callee: PythonFunction): void {
    const { name, returns, definition } = callee;
    const { parameters, args } = this.parametersOf(callee, name, 0);
    const result = this.resultText(returns, definition.returns);
    this.parts.push(`function $_${name}(${parameters}): ${result} {\n  ${this.answer(callee, args)}\n}`);
    this.exports.push(name);
  }

  private classText(name: string, type: InstanceType): void {
    const { entries } = this;
    const initializer = type.method("__init__");
    const isMade = !initializer || canBeCalled(initializer);
    const { parameters, args } =
      initializer && isMade ? this.parametersOf(initializer, name, 1) : { parameters: "", args: [] };
    const made = isMade
      ? `${entries.construct(type)}(${args.join(", ")})`
      : `$fail("only Python can make a ${name}, which takes a tuple")`;
    const members = [
      `#self: any;`,
      `constructor(${parameters}) {
    if ($adopted === null) this.#self = ${made};
    else {
      this.#self = $adopted;
      $adopted = null;
    }
    ${entries.hold(type)}(this.#self, this);
  }`,
      `static $in(v: any, what: string): any {
    if (v === null || v === undefined) return null;
    return v instanceof $_${name} ? v.#self : $fail(what);
  }`,
    ];
    const hasText = Boolean(type.method("__str__") ?? type.method("__repr__"));
    const taken = hasText ? ["constructor", "toString"] : ["constructor"];
    for (const member of taken)
      if (type.knows(member) || type.hasMethod(member) || type.isProperty(member))
        refuse(`the class ${name} has a member '${member}', which means something else in JavaScript`, type.definition);
    const properties = type.propertyNames;
    if (type.isStatic("prototype"))
      refuse(`the static method 'prototype' of ${name} means something else in JavaScript`, type.definition);
    for (const field of [...type.fieldNames, ...properties])
      if (isPublic(field) && canCross(type.field(field)!)) members.push(...this.fieldText(type, field));
    for (const method of type.definition.methods) {
      if (method.name === "__str__" || method.name === "__repr__" || properties.includes(writtenMember(method.name)))
        continue;
      if (isPublic(method.name) && canBeCalled(type.method(method.name)!))
        members.push(this.methodText(name, type.method(method.name)!));
    }
    if (hasText) members.push(`toString(): string {\n    return ${entries.text(type)}(this.#self);\n  }`);
    this.parts.push(
      `class $_${name} {\n  ${members.join("\n  ")}\n}`,
      `function $out_${name}(v: any): any {
  if (v === null) return null;
  const known = ${entries.holder(type)}(v);
  if (known !== null) return known;
  $adopted = v;
  return new ($_${name} as any)();
}`,
    );
    if (isPublic(name)) this.exports.push(name);
  }

  /** The struct that holds an object of TypeScript for Python, and the object in one. */
  private foreignClassText(name: string, type: InstanceType): void {
    const { entries } = this;
    this.parts.push(
      `function $wrap_${name}(v: any, what: string): any {
  if (v === null || v === undefined) return null;
  return v instanceof $_${name} ? ${entries.wrap(type)}(v) : $fail(what);
}`,
      `function $out_${name}(v: any): any {\n  return v === null ? null : ${entries.holder(type)}(v);\n}`,
    );
  }

  private exitText({ name, parameters, returns, use, result }: Exit): void {
    const args = parameters.map((type, index) => this.outward(type, `a${index}`));
    const answer = returns === "None" ? use(args) : `return ${this.inward(returns, use(args), result)}`;
    this.parts.push(`function ${name}(${argumentNames(parameters)}): any {\n  ${answer};\n}`);
  }

  private fieldText(type: InstanceType, field: string): string[] {
    const { entries } = this;
    const fieldType = type.field(field)!;
    const getter = type.accessor("get", field);
    const declared = getter
      ? getter.definition.returns
      : type.definition.fields.find(({ name }) => name === field)?.annotation;
    const text = this.typeText(fieldType, declared);
    const read = `get ${field}(): ${text} {
    return ${this.outward(fieldType, `${entries.read(type, field)}(this.#self)`)};
  }`;
    if (getter && !type.accessor("set", field)) return [read];
    const value = this.inward(fieldType, "v", `${type}.${field}`);
    return [read, `set ${field}(v: ${text}) {\n    ${entries.write(type, field)}(this.#self, ${value});\n  }`];
  }

  private methodText(className: string, method: PythonFunction): string {
    const { returns, definition } = method;
    const { name, isStatic } = definition;
    const { parameters, args } = this.parametersOf(method, `${className}.${name}`, isStatic ? 0 : 1);
    const result = this.resultText(returns, definition.returns);
    const answer = this.answer(method, isStatic ? args : ["this.#self", ...args]);
    return `${isStatic ? "static " : ""}${name}(${parameters}): ${result} {\n    ${answer}\n  }`;
  }

  /** The parameters from the one with the index `first` on, and what the entry gets for them. */
  private parametersOf(callee: FunctionSignature, name: string, first: number) {
    const { definition, parameters } = callee;
    const own = definition.parameters.slice(first);
    const text = own.map((parameter, index) => {
      const { standard, isMade } = parameter;
      const type = this.typeText(
        parameters[first + index]!,
        standard?.kind === "none" ? undefined : parameter.annotation,
      );
      return `$_${parameter.name}: ${type}${standard ? ` = ${isMade ? this.madeBy(callee, standard) : literal(standard)}` : ""}`;
    });
    // Between the look at the list and the end of the call no code of the program may run, which could change it: none
    // that Python calls, and none that looks at a later argument, as a getter or a replaced `charCodeAt` does.
    const isLent = (index: number) =>
      this.exits.length === 0 &&
      this.ownership.borrows(callee.name, index) &&
      parameters.slice(index + 1).every((type) => type === "float" || type === "int" || type === "bool");
    const args = own.map((parameter, index) => {
      const where = `${name}(): '${parameter.name}'`;
      return this.inward(parameters[first + index]!, `$_${parameter.name}`, where, isLent(first + index));
    });
    return { parameters: text.join(", "), args };
  }

  /** The value that the call `standard` of a function of Python makes. */
  private madeBy({ module }: FunctionSignature, standard: Expression): string {
    const { callee } = standard as ExpressionOf<"call">;
    const made = module.function((callee as ExpressionOf<"name">).name)!;
    return this.outward(made.returns as ValueType, `${this.entries.call(made)}()`);
  }

  private answer(callee: PythonFunction, args: readonly string[]): string {
    const { name, returns } = callee;
    const call = `${this.entries.call(callee)}(${args.join(", ")})`;
    return returns === "None" ? `${call};` : `return ${this.outward(returns, call, this.ownership.givesAway(name))};`;
  }

  private resultText(type: ResultType, annotation: Annotation | undefined): string {
    return type === "None" ? "void" : this.typeText(type, annotation);
  }

  /** Without an annotation nobody says that an instance is never None. */
  private typeText(type: ValueType, annotation: Annotation | undefined): string {
    if (typeof type === "string") return SCALARS[type].type;
    if (isList(type)) return `(${this.typeText(type.element, annotation && elementOf(annotation))})[]`;
    return `$_${type}${!annotation || takesNone(annotation) ? " | null" : ""}`;
  }

  /**
   * The Python value for the value `text` of JavaScript, or a `TypeError` that names its place, `where`. (#9872) A list
   * that `isLent` is only read, and only while the entry runs.
   */
  private inward(type: ValueType, text: string, where: string, isLent = false): string {
    return `${this.inwardCarrier(type, isLent)}(${text}, ${JSON.stringify(`${where} has to be ${type}`)})`;
  }

  private inwardCarrier(type: ValueType, isLent = false): string {
    if (isInstance(type)) return type.isForeign ? `$wrap_${type}` : `$_${type}.$in`;
    if (isList(type))
      return this.listCarrier(type, isLent ? "$lend_list$" : "$in_list$", (name) => {
        const { entries } = this;
        const shared = holdsNumbers(type)
          ? `const shared = ${entries.share(type, isLent)}(v);\n  if (shared !== null) return shared;\n  `
          : "";
        return `function ${name}(v: any, what: string): any {
  ${shared}if (!Array.isArray(v)) $fail(what);
  const items = ${entries.list("_new_list", type)}();
  for (let i = 0; i < v.length; i++) ${entries.list("_add", type)}(items, ${this.inwardCarrier(type.element)}(v[i], what));
  return items;
}`;
      });
    if (type === "str") this.carrier("$isPlain", () => IS_PLAIN);
    const { type: result, condition } = SCALARS[type as ScalarType];
    const value = type === "int" ? "v + 0" : "v";
    return this.carrier(
      `$in_${type}`,
      (name) =>
        `function ${name}(v: any, what: string): ${result} {\n  return ${condition} ? ${value} : $fail(what);\n}`,
    );
  }

  /** The JavaScript value for the value `text` that an entry answers. (#9872) Python keeps no list that `isGiven`. */
  private outward(type: ValueType, text: string, isGiven = false): string {
    if (isInstance(type)) return `$out_${type}(${text})`;
    if (!isList(type)) return text;
    const name = this.listCarrier(type, isGiven ? "$give_list$" : "$out_list$", (carrier) => {
      const { entries } = this;
      const adopted = holdsNumbers(type)
        ? `const given = ${entries.adopt(type, isGiven)}(items, result);\n  if (given !== null) return given;\n  `
        : "";
      return `function ${carrier}(items: any): any {
  const result: any[] = [];
  ${adopted}const count = ${entries.list("_count", type)}(items);
  for (let i = 0; i < count; i++) result.push(${this.outward(type.element, `${entries.list("_item", type)}(items, i)`)});
  return result;
}`;
    });
    return `${name}(${text})`;
  }

  private listCarrier(type: ListType, prefix: string, text: (name: string) => string): string {
    if (!this.listTypes.includes(type)) this.listTypes.push(type);
    return this.carrier(`${prefix}${this.listTypes.indexOf(type)}`, text);
  }

  private carrier(name: string, text: (name: string) => string): string {
    if (!this.carriers.has(name)) {
      this.carriers.add(name);
      this.parts.push(text(name));
    }
    return name;
  }
}

/** (#9872) What Python and JavaScript both have as a vector of f64. */
const holdsNumbers = ({ element }: ListType): boolean => element === "int" || element === "float";

/**
 * What an entry can answer, written so that no analysis of the JavaScript can hold it for less. Pointers are never looked
 * into, so an object of the language stands for them.
 */
const ANSWERS: Readonly<Record<ScalarType | "None" | "pointer", string>> = {
  float: "$some++ === 0 ? 0 / 0 : $some > 2 ? -1e300 : 0.5",
  int: "$some++ === 0 ? 9007199254740991 : -9007199254740991",
  bool: "$some++ === 0",
  str: '$some++ === 0 ? "a" : "\\u1234b"',
  None: "undefined",
  pointer: "$some++ === 0 ? null : Error.prototype",
};

const someOf = (type: BorderType | "None"): string =>
  ANSWERS[type === "None" || (isPython(type) && typeof type === "string") ? type : "pointer"];

const argumentNames = (parameters: readonly unknown[]): string =>
  parameters.map((_, index) => `a${index}: any`).join(", ");

/** The second import keeps the file and its place in the order also where Python uses none of the names. */
const importText = ({ specifier, names }: ImportedFile): string =>
  `import { ${names.map(({ name, local }) => `${name} as $_${local}`).join(", ")} } from ${JSON.stringify(specifier)};\nimport ${JSON.stringify(specifier)};`;

/** Python can use the exits at any time and with any values, and raise an exception. */
function exitsText(exits: readonly Exit[]): string {
  const raise = { name: RAISE, parameters: ["js", "js"] as const };
  const calls = [raise, ...exits].map(({ name, parameters }) => `${name}(${parameters.map(someOf).join(", ")});`);
  return `function ${EXITS}(): void {\n  if ($some++ !== 7) return;\n  ${calls.join("\n  ")}\n}`;
}

/** The place of an entry, whose body `join.ts` replaces. */
function stub({ name, parameters, returns }: Pick<Entry, "name" | "parameters" | "returns">): string {
  const answers: Partial<Record<string, string>> = {
    js: "$held",
    array: `$some++ === 0 ? null : a${parameters.indexOf("array")}`,
  };
  const answer = answers[String(returns)] ?? someOf(returns);
  const kept = parameters.includes("js") ? `$held = a${parameters.indexOf("js")};\n  ` : "";
  return `function ${name}(${argumentNames(parameters)}): any {\n  ${kept}${EXITS}();\n  return ${answer};\n}`;
}

/** A default, which the parser takes only as a constant. */
function literal(value: Expression): string {
  switch (value.kind) {
    case "none":
      return "null";
    case "str":
      return JSON.stringify(value.value);
    case "negate":
      return `-${literal(value.operand)}`;
    case "int":
    case "float":
    case "bool":
      return String(value.value);
    default:
      return refuse("this default is not supported in an imported module", value);
  }
}
