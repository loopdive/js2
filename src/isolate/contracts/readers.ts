// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Functions that read a value from a package as the type a contract gives it. A list or an object is built anew, with the
 * properties that the type names. Each is read once, so the package cannot change it after the check, and a getter or a
 * proxy cannot give another value the second time.
 */
import type * as TS from "typescript";
import { ts } from "../../ts-api.js";

/** Names of the generated module start like this, and go on with a number or the name of a function. */
export const NAMES = "contract$";

type Declaration = TS.InterfaceDeclaration | TS.TypeAliasDeclaration;

/** One of the types that a value can have: the test for it, and the statements that return what is read then. */
interface Alternative {
  readonly test: string;
  readonly read: string;
  /** Of two that hold others, no test could tell which one is meant. */
  readonly holds?: "a list" | "an object";
}

const primitive = (type: string): Alternative => ({ test: `typeof value === "${type}"`, read: "return value;" });
const exactly = (text: string): Alternative => ({ test: `value === ${text}`, read: `return ${text};` });

const KEYWORDS: Partial<Record<TS.SyntaxKind, Alternative>> = {
  [ts.SyntaxKind.NumberKeyword]: primitive("number"),
  [ts.SyntaxKind.StringKeyword]: primitive("string"),
  [ts.SyntaxKind.BooleanKeyword]: primitive("boolean"),
  [ts.SyntaxKind.BigIntKeyword]: primitive("bigint"),
  [ts.SyntaxKind.UndefinedKeyword]: exactly("undefined"),
  [ts.SyntaxKind.VoidKeyword]: exactly("undefined"),
};

export class Readers {
  readonly #declared = new Map<string, Declaration>();
  /** The name of the reader for each type. */
  readonly #names = new Map<string, string>();
  readonly #sources: string[] = [];

  constructor(
    tree: TS.SourceFile,
    private readonly provider: string,
  ) {
    for (const node of tree.statements) {
      if (!ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) continue;
      if (this.#declared.has(node.name.text)) refuseAt(node, `a second type ${node.name.text}`);
      this.#declared.set(node.name.text, node);
    }
  }

  sources(): readonly string[] {
    return this.#sources;
  }

  /** The name of a function that reads a value of the type; `place` says in an error where it came from. */
  readerOf(type: TS.TypeNode, place: string, isOptional = false): string {
    const declared = isOptional ? undefined : this.#declarationOf(type)?.name.text;
    const key = declared ?? `${type.pos}-${type.end}`;
    const known = this.#names.get(key);
    if (known) return known;
    const name = `${NAMES}${this.#names.size}`;
    // Before its parts: a type can hold itself.
    this.#names.set(key, name);
    const alternatives = this.#alternatives(type, declared ?? place, new Set());
    if (isOptional) alternatives.push(exactly("undefined"));
    for (const kind of ["a list", "an object"])
      if (alternatives.filter(({ holds }) => holds === kind).length > 1)
        refuseAt(type, `a value cannot show which type it has where two of them are ${kind}`);
    // A list is an object too.
    alternatives.sort((a, b) => Number(a.holds === "an object") - Number(b.holds === "an object"));
    const expected = `${type.getText().replace(/\s+/g, " ")}${isOptional ? " or undefined" : ""}`;
    const message = `${this.provider} broke its contract: ${declared ? "a value" : place} has to be ${expected}`;
    this.#sources.push(
      [
        `function ${name}(value) {`,
        ...alternatives.map(({ test, read }) => `  if (${test}) { ${read} }`),
        `  throw new TypeError(${JSON.stringify(message)});`,
        "}",
      ].join("\n"),
    );
    return name;
  }

  #declarationOf(type: TS.Node): Declaration | undefined {
    if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) || type.typeArguments) return undefined;
    return this.#declared.get(type.typeName.text);
  }

  #alternatives(type: TS.TypeNode, place: string, within: ReadonlySet<Declaration>): Alternative[] {
    const keyword = KEYWORDS[type.kind];
    if (keyword) return [keyword];
    if (ts.isParenthesizedTypeNode(type)) return this.#alternatives(type.type, place, within);
    if (ts.isUnionTypeNode(type)) return type.types.flatMap((each) => this.#alternatives(each, place, within));
    if (ts.isLiteralTypeNode(type)) return [exactly(type.literal.getText())];
    if (ts.isTypeLiteralNode(type)) return [this.#object(type.members, place)];
    const element = elementOf(type);
    if (element) return [this.#list(element, place)];
    const declaration = this.#declarationOf(type);
    if (!declaration || declaration.typeParameters || within.has(declaration))
      return refuseAt(type, `a contract cannot check the type ${type.getText()}`);
    if (ts.isTypeAliasDeclaration(declaration))
      return this.#alternatives(declaration.type, place, new Set([...within, declaration]));
    if (declaration.heritageClauses) refuseAt(declaration, "a contract cannot check an interface that extends another");
    return [this.#object(declaration.members, declaration.name.text)];
  }

  #list(element: TS.TypeNode, place: string): Alternative {
    const reader = this.readerOf(element, `${place}[…]`);
    const read = `const list = [];
    const length = value.length;
    for (let i = 0; i < length; i++) list.push(${reader}(value[i]));
    return list;`;
    return { test: "Array.isArray(value)", read, holds: "a list" };
  }

  #object(members: TS.NodeArray<TS.TypeElement>, place: string): Alternative {
    const properties = members.map((member) => {
      if (!ts.isPropertySignature(member) || !member.type || !isSpelled(member.name))
        return refuseAt(member, "a contract can only check properties that have a name and a type");
      const { text } = member.name;
      if (text === "__proto__") refuseAt(member, "a contract cannot have a property __proto__");
      const reader = this.readerOf(member.type, `${place}.${text}`, member.questionToken !== undefined);
      return `${JSON.stringify(text)}: ${reader}(value[${JSON.stringify(text)}])`;
    });
    const read = `return { ${properties.join(", ")} };`;
    return { test: `typeof value === "object" && value !== null`, read, holds: "an object" };
  }
}

const isSpelled = (name: TS.PropertyName): name is TS.Identifier | TS.StringLiteral =>
  ts.isIdentifier(name) || ts.isStringLiteral(name);

/** `T` of `T[]`, `readonly T[]` and `Array<T>`. */
function elementOf(type: TS.TypeNode): TS.TypeNode | undefined {
  if (ts.isArrayTypeNode(type)) return type.elementType;
  if (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword) return elementOf(type.type);
  if (!ts.isTypeReferenceNode(type) || !/^(Readonly)?Array$/.test(type.typeName.getText())) return undefined;
  return type.typeArguments?.[0];
}

export function refuseAt(node: TS.Node, reason: string): never {
  const source = node.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(node.getStart());
  throw new Error(`${source.fileName}:${line + 1}: ${reason}`);
}
