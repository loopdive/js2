// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads the declarations of C: types, structs, variables and their initializers. */
import { type Constant, constantOf, convertedConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { ExpressionParser } from "./expression-parser.js";
import type { Expression, Initializer, InitializerItem, Node, Variable } from "./syntax.js";
import type { Token } from "./tokens.js";
import {
  BOOL,
  CHAR,
  type CType,
  decayed,
  defineStruct,
  DOUBLE,
  FLOAT,
  type FunctionType,
  INT,
  LONG,
  LONG_LONG,
  type Member,
  pointerTo,
  SHORT,
  SIGNED_CHAR,
  sizeOf,
  type StructType,
  TEXT,
  UNSIGNED,
  UNSIGNED_CHAR,
  UNSIGNED_LONG,
  UNSIGNED_LONG_LONG,
  UNSIGNED_SHORT,
  VOID,
} from "./types.js";

/** The words of a type in alphabetical order, without `int` beside others and without `signed` where it says nothing. */
const TYPES: ReadonlyMap<string, CType> = new Map<string, CType>([
  ["void", VOID],
  ["_Bool", BOOL],
  ["char", CHAR],
  ["char signed", SIGNED_CHAR],
  ["char unsigned", UNSIGNED_CHAR],
  ["short", SHORT],
  ["short unsigned", UNSIGNED_SHORT],
  ["int", INT],
  ["unsigned", UNSIGNED],
  ["long", LONG],
  ["long unsigned", UNSIGNED_LONG],
  ["long long", LONG_LONG],
  ["long long unsigned", UNSIGNED_LONG_LONG],
  ["float", FLOAT],
  ["double", DOUBLE],
  ["__builtin_va_list", TEXT],
]);
const TYPE_WORDS = /^(?:void|_Bool|char|short|int|long|signed|unsigned|float|double|__builtin_va_list)$/;
/** They change nothing about how the program is translated here. */
const IGNORED = /^(?:volatile|register|inline|__inline|__inline__|restrict|__restrict|__restrict__|_Noreturn)$/;
const STORAGE = /^(?:static|extern|typedef)$/;

export interface Specifiers {
  readonly type: CType;
  readonly storage: "static" | "extern" | "typedef" | undefined;
  readonly isConst: boolean;
}
export interface Declarator extends Node {
  readonly name: string;
  readonly type: CType;
  /** The names of a function's parameters. */
  readonly parameters: readonly Variable[] | undefined;
}

export class DeclarationParser extends ExpressionParser {
  private unnamed = 0;
  private locals = 0;

  protected startsType({ kind, text }: Token = this.next): boolean {
    if (kind !== "name") return false;
    const isWord = /^(?:const|struct|union|enum)$/.test(text) || TYPE_WORDS.test(text) || IGNORED.test(text);
    return isWord || STORAGE.test(text) || text === "__attribute__" || this.scope.type(text) !== undefined;
  }

  protected override typeInParentheses(): CType | undefined {
    if (!this.is("(") || !this.startsType(this.ahead(1))) return undefined;
    this.take();
    const type = this.typeName();
    this.expect(")");
    return type;
  }

  /** `__builtin_va_arg(list, type)` is the only call with a type as an argument. */
  protected override primary(): Expression {
    if (!this.is("__builtin_va_arg")) return super.primary();
    const { position } = this.take();
    this.expect("(");
    const list = this.assignment();
    this.expect(",");
    const type = this.typeName();
    this.expect(")");
    return { kind: "next-argument", list, type, position };
  }

  protected typeName(): CType {
    return this.declarator(this.specifiers().type).type;
  }

  protected specifiers(): Specifiers {
    const first = this.next;
    const words: string[] = [];
    let type: CType | undefined;
    let storage: Specifiers["storage"];
    let isConst = false;
    for (;;) {
      const { text } = this.next;
      if (this.next.kind !== "name") break;
      if (this.accept("const")) isConst = true;
      else if (this.is("__attribute__")) this.attribute();
      else if (IGNORED.test(text)) this.take();
      else if (STORAGE.test(text)) storage = this.take().text as Specifiers["storage"];
      else if (TYPE_WORDS.test(text)) words.push(this.take().text);
      else if (type || words.length) break;
      else if (text === "struct" || text === "union") type = this.struct();
      else if (this.accept("enum")) type = this.enumeration();
      else if (this.scope.type(text)) type = this.scope.type(this.take().text);
      else break;
    }
    if (words.length) type = typeOfWords(words);
    if (!type) refuse(`expected a type, found ${first.text}`, first);
    return { type, storage, isConst };
  }

  protected attribute(): void {
    while (this.accept("__attribute__")) {
      const start = this.expect("(");
      for (let depth = 1; depth > 0; ) {
        const { text, kind } = this.take();
        if (kind === "end") refuse("the attribute does not end", start);
        depth += text === "(" ? 1 : text === ")" ? -1 : 0;
      }
    }
  }

  private struct(): StructType {
    const isUnion = this.take().text === "union";
    this.attribute();
    const at = this.next;
    const name = at.kind === "name" ? this.take().text : `struct ${++this.unnamed}`;
    const isDefined = this.is("{");
    const struct = this.scope.struct(name, isDefined || this.is(";"));
    if (!isDefined) return struct;
    if (struct.members) refuse(`${name} is defined twice`, at);
    this.take();
    const members: Pick<Member, "name" | "type">[] = [];
    while (!this.accept("}")) {
      const { type } = this.specifiers();
      if (this.is(";")) members.push({ name: undefined, type });
      while (!this.accept(";")) {
        const declared = this.declarator(type);
        if (this.is(":")) refuse("bit fields are not supported", this.next);
        if (sizeOf(declared.type) === undefined) refuse(`the size of ${declared.name} is not known`, declared);
        members.push(declared);
        if (!this.is(";")) this.expect(",");
      }
    }
    defineStruct(struct, members, isUnion);
    return struct;
  }

  /** GCC and Clang make an `enum` unsigned if none of its constants is negative. */
  private enumeration(): CType {
    // No other name has a space.
    const tag = `enum ${this.next.kind === "name" ? this.take().text : ""}`;
    if (!this.accept("{")) return this.scope.type(tag) ?? refuse(`${tag} is not defined`, this.next);
    let [next, least] = [0, 0];
    this.list("}", () => {
      const { text } = this.name();
      const value = this.accept("=") ? this.constant(this.conditional()) : next;
      this.scope.define(text, { enumerator: { type: INT, value: BigInt(value) } });
      least = Math.min(least, value);
      next = value + 1;
    });
    const type = least < 0 ? INT : UNSIGNED;
    this.scope.define(tag, { type });
    return type;
  }

  /** The name and the type of one thing that a declaration declares; a type name has an empty name. */
  protected declarator(base: CType): Declarator {
    let type = base;
    while (this.accept("*")) {
      type = pointerTo(type);
      while (this.next.kind === "name" && (IGNORED.test(this.next.text) || this.is("const"))) this.take();
    }
    this.attribute();
    const { position } = this.next;
    // `(*name)(...)`: what stands in the parentheses is applied to the type that is read behind them.
    if (this.is("(") && (this.is("*", this.ahead(1)) || this.is("(", this.ahead(1)))) {
      const start = this.at;
      this.skipParentheses();
      const outer = this.suffix(type).type;
      const end = this.at;
      this.at = start + 1;
      const inner = this.declarator(outer);
      this.expect(")");
      this.at = end;
      return inner;
    }
    const name = this.next.kind === "name" ? this.take().text : "";
    return { name, position, ...this.suffix(type) };
  }

  private skipParentheses(): void {
    let depth = 0;
    do {
      const token = this.take();
      if (token.kind === "end") refuse("a ) is missing", token);
      depth += this.is("(", token) ? 1 : this.is(")", token) ? -1 : 0;
    } while (depth > 0);
  }

  /** `[length]` and `(parameters)` behind a name. */
  private suffix(type: CType): Pick<Declarator, "type" | "parameters"> {
    if (this.accept("(")) {
      const parameters: Variable[] = [];
      const variadic = this.parameters(parameters);
      this.attribute();
      const types = parameters.map((parameter) => parameter.type);
      const made: FunctionType = { kind: "function", returns: type, parameters: types, variadic };
      return { type: made, parameters };
    }
    if (!this.accept("[")) return { type, parameters: undefined };
    while (this.accept("static") || this.accept("const") || this.accept("restrict"));
    const length = this.is("]") ? undefined : this.constant(this.assignment());
    this.expect("]");
    return { type: { kind: "array", of: this.suffix(type).type, length }, parameters: undefined };
  }

  /** Whether the function takes more arguments than it names. */
  private parameters(found: Variable[]): boolean {
    if (this.is("void") && this.is(")", this.ahead(1))) this.take();
    let variadic = false;
    this.list(")", () => {
      if (this.accept("...")) {
        variadic = true;
        return;
      }
      const { name, type, position } = this.declarator(this.specifiers().type);
      const passed = type.kind === "function" ? pointerTo(type) : decayed(type);
      found.push({
        name,
        type: passed,
        initializer: undefined,
        storage: "automatic",
        local: this.local(name),
        position,
      });
    });
    return variadic;
  }

  /** What stands behind the type of a declaration, up to the semicolon. */
  protected variables({ type, storage, isConst }: Specifiers, isLocal: boolean, first?: Declarator): Variable[] {
    const variables: Variable[] = [];
    for (let given = first; given || !this.accept(";"); given = undefined) {
      const declared = given ?? this.declarator(type);
      const { name, position } = declared;
      this.attribute();
      if (!name) refuse(`expected a name, found ${this.next.text}`, this.next);
      if (storage === "typedef") this.scope.define(name, { type: declared.type });
      else {
        const local = isLocal ? this.local(name) : undefined;
        this.scope.define(name, "other", local);
        const initializer = this.accept("=") ? this.initializer() : undefined;
        const value = isConst ? this.constantIn(declared.type, initializer) : undefined;
        if (value) this.scope.define(name, { constant: value }, local);
        const kept = storage ?? (isLocal ? "automatic" : "static");
        variables.push({ name, type: declared.type, initializer, storage: kept, local, position });
      }
      if (!this.is(";")) this.expect(",");
    }
    return variables;
  }

  private local(name: string): string {
    return `${name}#${++this.locals}`;
  }

  /** The value of a `const` integer, which can be the length of an array. */
  private constantIn(type: CType, initializer: Initializer | undefined): Constant | undefined {
    if (type.kind !== "integer" || !initializer || initializer.kind === "list") return undefined;
    const value = constantOf(initializer, ({ name }) => this.scope.constant(name));
    return value && convertedConstant(value, type);
  }

  private initializer(): Initializer {
    if (!this.is("{")) return this.assignment();
    const { position } = this.take();
    const items = this.list("}", (): InitializerItem => {
      let designator: string | number | undefined;
      if (this.accept(".")) designator = this.name().text;
      else if (this.accept("[")) {
        designator = this.constant(this.conditional());
        this.expect("]");
      }
      if (designator !== undefined) this.expect("=");
      return { designator, value: this.initializer() };
    });
    return { kind: "list", items, position };
  }
}

function typeOfWords(words: readonly string[]): CType {
  const count = (word: string): number => words.filter((other) => other === word).length;
  const others = words.filter((word) => word !== "int" && (word !== "signed" || count("char")));
  // `long double` is a `double` here.
  if (count("double")) return DOUBLE;
  return TYPES.get(others.sort().join(" ") || "int") ?? INT;
}
