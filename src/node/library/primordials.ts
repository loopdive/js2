// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * TEMPORARY (#8802): a `primordials` object with exactly the names a program needs, until js2 runs Node's
 * `lib/internal/per_context/primordials.js` whole.
 *
 * Two sources, both of them Node's: a name that file makes by copying a property of an intrinsic object gets that copy
 * spelled out (`StringPrototypeSlice` is `uncurryThis(String.prototype.slice)`), and everything it writes by hand
 * (`SafeMap`, `makeSafe`, `SafePromiseAll`) is its own text, cut out statement by statement.
 */
import { ts } from "../../ts-api.js";

/** The intrinsic objects `primordials.js` copies, by how it treats a method: Node's lists, in Node's order. */
const NAMESPACES = ["Atomics", "JSON", "Math", "Proxy", "Reflect"];
const CONSTRUCTORS =
  `AggregateError Array ArrayBuffer BigInt BigInt64Array BigUint64Array Boolean DataView Date Error EvalError
  FinalizationRegistry Float32Array Float64Array Function Int16Array Int32Array Int8Array Iterator Map Number Object
  RangeError ReferenceError RegExp Set String Symbol SyntaxError TypeError URIError Uint16Array Uint32Array Uint8Array
  Uint8ClampedArray WeakMap WeakRef WeakSet`.split(/\s+/);
const GLOBAL_VALUES =
  "Proxy globalThis decodeURI decodeURIComponent encodeURI encodeURIComponent escape eval unescape".split(" ");
const TYPED_ARRAY = "Reflect.getPrototypeOf(Uint8Array)";
/** Prototypes no global names, as `primordials.js` reaches them. */
const HIDDEN_PROTOTYPES: Readonly<Record<string, string>> = {
  ArrayIteratorPrototype: "Reflect.getPrototypeOf(Array.prototype[Symbol.iterator]())",
  AsyncFunctionPrototype: "Reflect.getPrototypeOf(async function() {})",
  AsyncGeneratorFunctionPrototype: "Reflect.getPrototypeOf(async function*() {})",
  AsyncIteratorPrototype: "Reflect.getPrototypeOf(Reflect.getPrototypeOf(async function*() {}).prototype)",
  GeneratorFunctionPrototype: "Reflect.getPrototypeOf(function*() {})",
  IteratorHelperPrototype: "Reflect.getPrototypeOf(Iterator.prototype.drop.call({ __proto__: null }, null))",
  // By a value that reaches it: js2 has no global `Iterator` yet.
  IteratorPrototype: "Reflect.getPrototypeOf(Reflect.getPrototypeOf(Array.prototype[Symbol.iterator]()))",
  MapIteratorPrototype: "Reflect.getPrototypeOf(new Map()[Symbol.iterator]())",
  RegExpStringIteratorPrototype: "Reflect.getPrototypeOf(RegExp.prototype[Symbol.matchAll]())",
  SetIteratorPrototype: "Reflect.getPrototypeOf(new Set()[Symbol.iterator]())",
  StringIteratorPrototype: "Reflect.getPrototypeOf(String.prototype[Symbol.iterator]())",
  WrapForValidIteratorPrototype: "Reflect.getPrototypeOf(Iterator.from({ __proto__: null }))",
};

type Copy = "plain" | "bound" | "uncurried";

/** `getNewKey` of `primordials.js`. */
const newKey = (key: string | symbol): string => {
  const [head, name] = typeof key === "symbol" ? ["Symbol", key.description!.slice(7)] : ["", key];
  return `${head}${name[0]!.toUpperCase()}${name.slice(1)}`;
};

const keyText = (key: string | symbol): string => (typeof key === "symbol" ? key.description! : JSON.stringify(key));

/**
 * Every name `primordials.js` copies from the intrinsics of the running Node, with the expression of its value.
 * `varargs` are its `varargsMethods`, which it copies a second time, to take their arguments as a list.
 */
export function copiedNames(varargs: ReadonlySet<string>): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const evaluate = (expression: string): object => new Function(`return ${expression}`)() as object;
  const copy = (expression: string, prefix: string, how: Copy): void => {
    const object = evaluate(expression);
    for (const key of Reflect.ownKeys(object)) {
      const access = typeof key === "string" && /^[\w$]+$/.test(key) ? `.${key}` : `[${keyText(key)}]`;
      const { get, set, value } = Reflect.getOwnPropertyDescriptor(object, key)!;
      const descriptor = `Reflect.getOwnPropertyDescriptor(${expression}, ${keyText(key)})`;
      if (get) names.set(`${prefix}Get${newKey(key)}`, `uncurryThis(${descriptor}.get)`);
      if (set) names.set(`${prefix}Set${newKey(key)}`, `uncurryThis(${descriptor}.set)`);
      if (get || set) continue;
      const member = `${expression}${access}`;
      const isMethod = typeof value === "function";
      const copied = { plain: member, bound: `${member}.bind(${expression})`, uncurried: `uncurryThis(${member})` };
      const name = `${prefix}${newKey(key)}`;
      names.set(name, isMethod ? copied[how] : member);
      if (varargs.has(name))
        names.set(`${name}Apply`, `applyBind(${member}${how === "uncurried" ? "" : `, ${expression}`})`);
    }
  };
  for (const name of GLOBAL_VALUES) names.set(name, name);
  for (const name of NAMESPACES) copy(name, name, "plain");
  for (const name of [...CONSTRUCTORS, "Promise"]) {
    if (!(name in globalThis)) continue;
    names.set(name, name);
    copy(name, name, name === "Promise" ? "bound" : "plain");
    copy(`${name}.prototype`, `${name}Prototype`, "uncurried");
  }
  // The same functions (§21.1.2.12-13); js2 refuses to read them off a `Number` whose keys no code lists (#9206).
  names.set("NumberParseFloat", "parseFloat");
  names.set("NumberParseInt", "parseInt");
  names.set("TypedArray", TYPED_ARRAY);
  copy(TYPED_ARRAY, "TypedArray", "uncurried");
  copy(`${TYPED_ARRAY}.prototype`, "TypedArrayPrototype", "uncurried");
  for (const [name, expression] of Object.entries(HIDDEN_PROTOTYPES)) {
    names.set(name, expression);
    copy(expression, name, "uncurried");
  }
  return names;
}

/** `primordials.name` that `statement` assigns, or undefined. */
function assignedPrimordial(statement: ts.Statement): string | undefined {
  if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) return undefined;
  const { left } = statement.expression;
  return ts.isPropertyAccessExpression(left) && left.expression.getText() === "primordials"
    ? left.name.text
    : undefined;
}

function declaredNames(statement: ts.Statement): string[] {
  if (ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) return [statement.name!.text];
  if (!ts.isVariableStatement(statement)) return [];
  return statement.declarationList.declarations.flatMap(({ name }) =>
    ts.isIdentifier(name) ? [name.text] : name.elements.map((element) => (element as ts.BindingElement).name.getText()),
  );
}

/** The names `node` mentions as variables, and those it reads from `primordials`. */
function mentions(node: ts.Node): { variables: Set<string>; primordials: Set<string> } {
  const found = { variables: new Set<string>(), primordials: new Set<string>() };
  const visit = (child: ts.Node): void => {
    if (ts.isPropertyAccessExpression(child) && child.expression.getText() === "primordials")
      found.primordials.add(child.name.text);
    else if (ts.isIdentifier(child)) found.variables.add(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/** The hand-written part of `primordials.js`: which statement defines which name. */
class HandWritten {
  readonly statements: readonly ts.Statement[];
  /** Local name to primordial name, for the file's own `const { Map, … } = primordials`. */
  readonly destructured = new Map<string, string>();
  readonly assigns = new Map<string, ts.Statement>();
  readonly declares = new Map<string, ts.Statement>();

  constructor(text: string) {
    this.statements = ts.createSourceFile("primordials.js", text, ts.ScriptTarget.Latest, true).statements.slice();
    for (const statement of this.statements) {
      const assigned = assignedPrimordial(statement);
      if (assigned !== undefined) this.assigns.set(assigned, statement);
      const [declaration] = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [];
      if (declaration?.initializer?.getText() === "primordials") {
        for (const element of (declaration.name as ts.ObjectBindingPattern).elements)
          this.destructured.set(element.name.getText(), (element.propertyName ?? element.name).getText());
      } else for (const name of declaredNames(statement)) this.declares.set(name, statement);
    }
  }

  /** The strings of the array `const name = […]`. */
  list(name: string): ReadonlySet<string> {
    const [declaration] = (this.declares.get(name) as ts.VariableStatement).declarationList.declarations;
    const { elements } = declaration!.initializer as ts.ArrayLiteralExpression;
    return new Set(elements.map((element) => (element as ts.StringLiteral).text));
  }
}

/** The names of `needed` nothing defines, and the program text that defines the others on `primordials`. */
export interface PrimordialsText {
  readonly text: string;
  readonly unknown: readonly string[];
}

/** The body of a function of one parameter `primordials` that puts `needed` on it and freezes it. `source` is Node's file. */
export function primordialsText(source: string, needed: Iterable<string>): PrimordialsText {
  const hand = new HandWritten(source);
  const copied = copiedNames(hand.list("varargsMethods"));
  const kept = new Set<ts.Statement>();
  const copies = new Set<string>();
  const locals = new Set<string>();
  const unknown = new Set<string>();
  const keep = (statement: ts.Statement): void => {
    if (kept.has(statement)) return;
    kept.add(statement);
    const { variables, primordials } = mentions(statement);
    const assigned = assignedPrimordial(statement);
    for (const name of primordials) if (name !== assigned) need(name);
    for (const name of variables) {
      const declaration = hand.declares.get(name);
      const primordial = hand.destructured.get(name);
      if (declaration) keep(declaration);
      if (primordial === undefined) continue;
      locals.add(name);
      need(primordial);
    }
  };
  const need = (name: string): void => {
    const statement = hand.assigns.get(name);
    if (statement) keep(statement);
    else if (copied.has(name)) copies.add(name);
    else unknown.add(name);
  };
  // Every copy may use them; they are the first statements of Node's file.
  need("uncurryThis");
  need("applyBind");
  for (const name of needed) need(name);
  const helpers = new Set([
    hand.declares.get("uncurryThis")!,
    hand.declares.get("applyBind")!,
    hand.declares.get("apply")!,
  ]);
  const textOf = (statements: Iterable<ts.Statement>) => [...statements].map((statement) => statement.getText());
  const inOrder = hand.statements.filter((statement) => kept.has(statement) && !helpers.has(statement));
  const destructured = [...locals].map((local) => {
    const name = hand.destructured.get(local)!;
    return name === local ? name : `${name}: ${local}`;
  });
  const handWritten = [
    ...(destructured.length > 0 ? [`const { ${destructured.join(", ")} } = primordials;`] : []),
    ...textOf(inOrder),
  ].join("\n");
  return {
    // The file's own names (`Map`, `Set`) hide the globals the copies are made from, so it gets a scope of its own.
    text: [
      '"use strict";',
      ...textOf(hand.statements.filter((statement) => helpers.has(statement))),
      ...[...copies].map((name) => `primordials.${name} = ${copied.get(name)};`),
      `(function () {\n${handWritten}\n})();`,
      "Object.freeze(primordials);",
    ].join("\n"),
    unknown: [...unknown],
  };
}
