// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) JavaScript that makes a value of each declared type, for the analysis to read; it never runs. What TypeScript
// computes, such as a mapped type, is unknown. TypeScript's own library is not needed: its types are known by name.
import type ts from "typescript";
import { TYPED_ARRAY_NAMES } from "../shared/contracts/value-bridge-abi.js";
import { ts as api } from "../ts-api.js";

/** The variable of the text that can hold anything. */
export const UNKNOWN = "unknown";
export const UNKNOWN_VALUE = `const ${UNKNOWN} = JSON.parse("0");`;

/** Types beyond this number are unknown: every one is code to analyse. */
const MAX_TYPES = 400;

type Signature = ts.SignatureDeclaration;
export type Member = ts.TypeElement | ts.ClassElement;

export const NUMBER = `Number(${UNKNOWN})`;
export const STRING = `String(${UNKNOWN})`;
export const BOOLEAN = `!!${UNKNOWN}`;

const KEYWORDS: Partial<Record<ts.SyntaxKind, string>> = {
  [api.SyntaxKind.StringKeyword]: STRING,
  [api.SyntaxKind.NumberKeyword]: NUMBER,
  [api.SyntaxKind.BooleanKeyword]: BOOLEAN,
  [api.SyntaxKind.BigIntKeyword]: "1n",
  [api.SyntaxKind.SymbolKeyword]: "Symbol()",
  [api.SyntaxKind.UndefinedKeyword]: "undefined",
  [api.SyntaxKind.VoidKeyword]: "undefined",
  [api.SyntaxKind.NeverKeyword]: "undefined",
  [api.SyntaxKind.TemplateLiteralType]: STRING,
  [api.SyntaxKind.TypePredicate]: BOOLEAN,
};

const LITERALS: Partial<Record<ts.SyntaxKind, string>> = {
  [api.SyntaxKind.StringLiteral]: STRING,
  [api.SyntaxKind.NoSubstitutionTemplateLiteral]: STRING,
  [api.SyntaxKind.NumericLiteral]: NUMBER,
  [api.SyntaxKind.PrefixUnaryExpression]: NUMBER,
  [api.SyntaxKind.BigIntLiteral]: "1n",
  [api.SyntaxKind.TrueKeyword]: BOOLEAN,
  [api.SyntaxKind.FalseKeyword]: BOOLEAN,
  [api.SyntaxKind.NullKeyword]: "null",
};

/** The types of the language by name, from the values of their arguments. */
const GLOBALS: Readonly<Record<string, (...of: string[]) => string>> = {
  Array: (of) => `[${of}]`,
  ReadonlyArray: (of) => `[${of}]`,
  Iterable: (of) => `[${of}]`,
  Iterator: (of) => `[${of}].values()`,
  IterableIterator: (of) => `[${of}].values()`,
  Generator: (of) => `[${of}].values()`,
  Promise: (of) => `Promise.resolve(${of})`,
  PromiseLike: (of) => `Promise.resolve(${of})`,
  Map: (key, value) => `new Map().set(${key}, ${value})`,
  ReadonlyMap: (key, value) => `new Map().set(${key}, ${value})`,
  Set: (of) => `new Set([${of}])`,
  ReadonlySet: (of) => `new Set([${of}])`,
  Record: (key, value) => `{ [${key}]: ${value} }`,
  RegExp: () => `new RegExp(${STRING})`,
  Date: () => "new Date()",
  Error: () => `new Error(${STRING})`,
  ...Object.fromEntries(TYPED_ARRAY_NAMES.map((name) => [name, () => `new ${name}()`])),
  // Not told apart from the type that they change.
  ...Object.fromEntries(
    ["Partial", "Required", "Readonly", "NonNullable", "Awaited"].map((name) => [name, (of: string) => of]),
  ),
};

const CLASS = api.SymbolFlags.Class;

export class DeclaredValues {
  /** The functions that make a value, by what declares the type. */
  readonly #makers = new Map<ts.Symbol | ts.Node, string>();
  readonly #texts: string[] = [];

  /**
   * `words`: those of the program; a property that is not among them is left out.
   * `constructors`: the code that names a class whose own code is there, by its symbol.
   */
  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly words: ReadonlySet<string>,
    private readonly constructors: ReadonlyMap<ts.Symbol, string> = new Map(),
  ) {}

  /** The functions that the values call. */
  get makers(): readonly string[] {
    return this.#texts;
  }

  /** Of a type; anything where there is none. */
  of(type: ts.TypeNode | undefined): string {
    if (!type) return UNKNOWN;
    const keyword = KEYWORDS[type.kind];
    if (keyword) return keyword;
    if (api.isLiteralTypeNode(type)) return LITERALS[type.literal.kind] ?? UNKNOWN;
    if (api.isParenthesizedTypeNode(type) || api.isOptionalTypeNode(type) || api.isRestTypeNode(type))
      return this.of(type.type);
    if (api.isArrayTypeNode(type)) return `[${this.of(type.elementType)}]`;
    if (api.isTupleTypeNode(type)) return `[${type.elements.map((each) => this.of(each)).join(", ")}]`;
    if (api.isNamedTupleMember(type)) return this.of(type.type);
    if (api.isUnionTypeNode(type)) return either(type.types.map((each) => this.of(each)));
    if (api.isTypeOperatorNode(type))
      return type.operator === api.SyntaxKind.ReadonlyKeyword ? this.of(type.type) : STRING;
    if (api.isTypeQueryNode(type)) return this.ofSymbol(this.#symbolAt(type.exprName));
    if (api.isTypeReferenceNode(type)) return this.#ofReference(type);
    if (api.isFunctionTypeNode(type)) return this.#made(type, () => [`return ${this.#functionOf([type])};`]);
    const members = this.#membersOf(type);
    return members ? this.#made(type, () => this.#object(members)) : UNKNOWN;
  }

  /** What an export or a global holds. */
  ofSymbol(named: ts.Symbol | undefined): string {
    const symbol = named && this.resolved(named);
    if (!symbol) return UNKNOWN;
    if (symbol.flags & CLASS) return this.#classOf(symbol);
    const declarations = symbol.declarations ?? [];
    const functions = declarations.filter(api.isFunctionDeclaration);
    const members = symbol.flags & api.SymbolFlags.ValueModule ? this.checker.getExportsOfModule(symbol) : [];
    const values = members.filter((each) => this.words.has(each.name) && this.isValue(each));
    if (functions.length > 0 || symbol.flags & api.SymbolFlags.ValueModule) {
      const properties = (): string[] =>
        values.map((each) => `made[${JSON.stringify(each.name)}] = ${this.ofSymbol(each)};`);
      return this.#made(symbol, () => [
        `const made = ${functions.length > 0 ? this.#functionOf(functions) : "{}"};`,
        ...properties(),
        "return made;",
      ]);
    }
    const variable = declarations.find(api.isVariableDeclaration);
    if (variable) return this.of(variable.type);
    const enumeration = declarations.find(api.isEnumDeclaration);
    if (!enumeration) return UNKNOWN;
    return `{ ${enumeration.members.map((each) => `${each.name.getText()}: ${ofEnumMember(each)}`).join(", ")} }`;
  }

  /** The arguments of a call, without those that a rest parameter collects. */
  argumentsOf({ parameters }: Signature): string {
    return parameters
      .filter(({ name, dotDotDotToken }) => !dotDotDotToken && name.getText() !== "this")
      .map(({ type, questionToken }) => (questionToken ? either([this.of(type), "undefined"]) : this.of(type)))
      .join(", ");
  }

  /** The members of an object type and of all that it extends; undefined for any other type. */
  membersOf(type: ts.TypeNode | undefined): readonly Member[] {
    return (type && this.#membersOf(type)) ?? [];
  }

  membersOfSymbol(symbol: ts.Symbol): Member[] {
    return (symbol.declarations ?? []).flatMap((each): Member[] => {
      if (!api.isInterfaceDeclaration(each) && !api.isClassDeclaration(each)) return [];
      const parents = (each.heritageClauses ?? [])
        .filter(({ token }) => token === api.SyntaxKind.ExtendsKeyword)
        .flatMap(({ types }) => types.map(({ expression }) => this.#symbolAt(expression)));
      const inherited = parents.flatMap((parent) => (parent && parent !== symbol ? this.membersOfSymbol(parent) : []));
      return [...inherited, ...each.members];
    });
  }

  resolved(symbol: ts.Symbol): ts.Symbol {
    return symbol.flags & api.SymbolFlags.Alias ? this.checker.getAliasedSymbol(symbol) : symbol;
  }

  isValue(symbol: ts.Symbol): boolean {
    return (this.resolved(symbol).flags & api.SymbolFlags.Value) !== 0;
  }

  #symbolAt(name: ts.Node): ts.Symbol | undefined {
    const symbol = this.checker.getSymbolAtLocation(name);
    return symbol && this.resolved(symbol);
  }

  /** A call of the function that makes the value, which `write` gives the body of: types can contain themselves. */
  #made(key: ts.Symbol | ts.Node, write: () => readonly string[]): string {
    const known = this.#makers.get(key);
    if (known) return known;
    if (this.#makers.size >= MAX_TYPES) return UNKNOWN;
    const name = `type${this.#makers.size}`;
    this.#makers.set(key, `${name}()`);
    this.#texts.push(`function ${name}() { ${write().join(" ")} }`);
    return `${name}()`;
  }

  #ofReference({ typeName, typeArguments }: ts.TypeReferenceNode): string {
    const symbol = this.#symbolAt(typeName);
    const [declaration] = symbol?.declarations ?? [];
    if (!symbol || !declaration) {
      const [first = UNKNOWN, ...others] = (typeArguments ?? []).map((each) => this.of(each));
      const name = typeName.getText();
      return Object.hasOwn(GLOBALS, name) ? GLOBALS[name]!(first, ...others, UNKNOWN) : UNKNOWN;
    }
    if (api.isTypeParameterDeclaration(declaration)) return this.of(declaration.constraint);
    if (api.isEnumMember(declaration)) return ofEnumMember(declaration);
    if (api.isEnumDeclaration(declaration)) return either(declaration.members.map(ofEnumMember));
    if (api.isTypeAliasDeclaration(declaration))
      return this.#made(symbol, () => [`return ${this.of(declaration.type)};`]);
    if (symbol.flags & CLASS) return this.#instanceOf(symbol);
    if (api.isInterfaceDeclaration(declaration))
      return this.#made(symbol, () => this.#object(this.membersOfSymbol(symbol)));
    return UNKNOWN;
  }

  /** An object made by the class, by its own code where that is there. */
  #instanceOf(symbol: ts.Symbol): string {
    const own = this.constructors.get(symbol);
    if (!own) return `new (${this.#classOf(symbol)})()`;
    const start = this.membersOfSymbol(symbol).filter(api.isConstructorDeclaration).at(-1);
    return this.#made(symbol, () => [`return new ${own}(${start ? this.argumentsOf(start) : ""});`]);
  }

  #classOf(symbol: ts.Symbol): string {
    const own = this.constructors.get(symbol);
    if (own) return own;
    return this.#made(symbol, () => {
      const members = this.membersOfSymbol(symbol).filter((each) => !isHidden(each));
      const [fixed, given] = [members.filter(isStatic), members.filter((each) => !isStatic(each))];
      return [
        `const made = class ${symbol.name === "default" ? "" : symbol.name} {`,
        `constructor() { ${this.#stores(given, "this").join(" ")} }`,
        "};",
        ...this.#stores(fixed, "made"),
        "return made;",
      ];
    });
  }

  #object(members: readonly Member[]): string[] {
    const calls = members.filter(api.isCallSignatureDeclaration);
    if (calls.length > 0)
      return [`const made = ${this.#functionOf(calls)};`, ...this.#stores(members, "made"), "return made;"];
    // What a literal holds is there from the start.
    const properties = this.#properties(members);
    const [certain, optional] = [
      properties.filter(({ isOptional }) => !isOptional),
      properties.filter((each) => each.isOptional),
    ];
    return [
      `const made = { ${certain.map(({ key, value }) => `${key}: ${value}`).join(", ")} };`,
      ...optional.map((each) => storeOf(each, "made")),
      "return made;",
    ];
  }

  /** Statements that give `object` its properties. */
  #stores(members: readonly Member[], object: string): string[] {
    return this.#properties(members).map((each) => storeOf(each, object));
  }

  #properties(members: readonly Member[]): Property[] {
    const methods = new Map<string, Signature[]>();
    const properties: Property[] = [];
    for (const each of members) {
      const key = keyOf(each);
      if (each.name && "text" in each.name && !this.words.has(each.name.text)) continue;
      if (api.isIndexSignatureDeclaration(each)) {
        const [parameter] = each.parameters;
        properties.push({ key: `[${this.of(parameter?.type)}]`, value: this.of(each.type) });
      } else if (key === undefined) continue;
      else if (api.isMethodSignature(each) || api.isMethodDeclaration(each))
        methods.set(key, [...(methods.get(key) ?? []), each]);
      else if (api.isPropertySignature(each) || api.isPropertyDeclaration(each) || api.isGetAccessorDeclaration(each)) {
        const isOptional = !api.isGetAccessorDeclaration(each) && each.questionToken !== undefined;
        properties.push({ key, value: this.of(each.type), isOptional });
      }
    }
    return [...properties, ...[...methods].map(([key, all]) => ({ key, value: this.#functionOf(all) }))];
  }

  /** A function that calls the functions it gets, and returns what one of `signatures` does. */
  #functionOf(signatures: readonly Signature[]): string {
    const count = Math.max(...signatures.map(({ parameters }) => parameters.length));
    const names = Array.from({ length: count }, (_, index) => `given${index}`);
    const calls = signatures.flatMap(({ parameters }) =>
      parameters.flatMap(({ type }, index) =>
        this.signaturesOf(type).map((each) => `given${index}(${this.argumentsOf(each)});`),
      ),
    );
    const result = either(signatures.map(({ type }) => this.of(type)));
    return `function (${names.join(", ")}) { ${[...new Set(calls)].join(" ")} return ${result}; }`;
  }

  /** How a value of the type can be called. */
  signaturesOf(type: ts.TypeNode | undefined): readonly Signature[] {
    if (!type) return [];
    if (api.isFunctionTypeNode(type)) return [type];
    if (api.isParenthesizedTypeNode(type)) return this.signaturesOf(type.type);
    if (api.isUnionTypeNode(type)) return type.types.flatMap((each) => this.signaturesOf(each));
    if (!api.isTypeReferenceNode(type)) return this.membersOf(type).filter(api.isCallSignatureDeclaration);
    const symbol = this.#symbolAt(type.typeName);
    const alias = symbol?.declarations?.find(api.isTypeAliasDeclaration);
    if (alias) return api.isFunctionTypeNode(alias.type) ? [alias.type] : [];
    return symbol ? this.membersOfSymbol(symbol).filter(api.isCallSignatureDeclaration) : [];
  }

  #membersOf(type: ts.TypeNode): readonly Member[] | undefined {
    if (api.isTypeLiteralNode(type)) return type.members;
    if (api.isIntersectionTypeNode(type)) return type.types.flatMap((each) => this.#membersOf(each) ?? []);
    if (!api.isTypeReferenceNode(type)) return undefined;
    const symbol = this.#symbolAt(type.typeName);
    if (!symbol) return undefined;
    const alias = symbol.declarations?.find(api.isTypeAliasDeclaration);
    return alias && api.isTypeLiteralNode(alias.type) ? alias.type.members : this.membersOfSymbol(symbol);
  }
}

interface Property {
  /** `["name"]`, or another expression in brackets. */
  readonly key: string;
  readonly value: string;
  readonly isOptional?: boolean;
}

const storeOf = ({ key, value, isOptional }: Property, object: string): string =>
  `${isOptional ? `if (${UNKNOWN}) ` : ""}${object}${key} = ${value};`;

/** Any one of the values. */
export function either(values: readonly string[]): string {
  const different = [...new Set(values)];
  if (different.length === 0) return UNKNOWN;
  return different.reduceRight((rest, value) => `(${UNKNOWN} ? ${value} : ${rest})`);
}

const ofEnumMember = ({ initializer }: ts.EnumMember): string =>
  initializer && api.isStringLiteral(initializer) ? STRING : NUMBER;

const hasModifier = (member: Member, flags: ts.ModifierFlags): boolean =>
  (api.getCombinedModifierFlags(member) & flags) !== 0;

export const isStatic = (member: Member): boolean => hasModifier(member, api.ModifierFlags.Static);
export const isHidden = (member: Member): boolean =>
  hasModifier(member, api.ModifierFlags.Private | api.ModifierFlags.Protected);

/** Whether the name can stand without quotes. */
export const isPlain = (name: string): boolean => /^[A-Za-z_$][\w$]*$/.test(name);

/** `["name"]` or another expression in brackets; undefined for a member that has no name of its own. */
export function keyOf({ name }: Member): string | undefined {
  if (!name || api.isPrivateIdentifier(name)) return undefined;
  if (api.isComputedPropertyName(name)) {
    const symbol = name.expression.getText();
    return /^Symbol\.\w+$/.test(symbol) ? `[${symbol}]` : undefined;
  }
  return `[${JSON.stringify(name.text)}]`;
}
