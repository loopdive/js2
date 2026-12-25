// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads types, constants and operands, of which instructions and whole modules consist. */
import type { Instruction, LlvmType, Operand, Value } from "./syntax.js";
import { LlvmTextError, type Token, type TokenKind, tokensOf } from "./tokens.js";

/** What stands around types and operands and only helps LLVM to optimize; some are followed by a number or a type. */
const ATTRIBUTES = new Set(
  (
    "noundef nocapture readonly writeonly readnone noalias nonnull returned signext zeroext inreg noreturn nounwind immarg " +
    "nofree nosync willreturn allocptr allocalign swiftself nest nofpclass dead_on_unwind writable range initializes " +
    "dereferenceable dereferenceable_or_null align sret byval byref elementtype preallocated inalloca"
  ).split(" "),
);
const FLOATING: Readonly<Record<string, 16 | 32 | 64 | 80>> = {
  half: 16,
  bfloat: 16,
  float: 32,
  double: 64,
  x86_fp80: 80,
};
const FLAGS = new Set("inbounds nuw nsw exact disjoint nneg fast nnan ninf nsz arcp contract afn reassoc".split(" "));

const CASTS = "trunc zext sext fptrunc fpext fptoui fptosi uitofp sitofp ptrtoint inttoptr bitcast addrspacecast".split(
  " ",
);
export const isCast = (word: string): boolean => CASTS.includes(word);

function floatingOf(token: Token): number {
  if (!token.text.startsWith("0x")) return Number(token.text);
  if (!/^0x[\dA-F]/.test(token.text) || /^0x[KLMHR]/.test(token.text))
    throw new LlvmTextError(`${token.text} has a width that is not supported`, token.line);
  return new Float64Array(BigUint64Array.of(BigInt(token.text)).buffer)[0]!;
}

function bytesOf(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let at = 0; at < text.length; at++) {
    if (text[at] !== "\\") bytes.push(text.charCodeAt(at));
    else if (text[at + 1] === "\\") bytes.push(text.charCodeAt(++at));
    else {
      bytes.push(Number.parseInt(text.slice(at + 1, at + 3), 16));
      at += 2;
    }
  }
  return Uint8Array.from(bytes);
}

/** What the attributes of a parameter say that matters: the type that its address points at. */
export interface Attributes {
  readonly byValue: LlvmType | undefined;
}

export class LlvmReader {
  private readonly tokens: readonly Token[];
  private at = 0;
  /** Where the definition of each named type begins, and the type once it was needed. */
  private readonly typePlaces = new Map<string, number>();
  private readonly types = new Map<string, LlvmType>();

  constructor(text: string) {
    this.tokens = tokensOf(text);
    this.tokens.forEach((token, index) => {
      const definition = token.kind === "local" && this.tokens[index + 2]?.text === "type";
      if (definition && this.tokens[index + 1]!.text === "=") this.typePlaces.set(token.text, index + 3);
    });
  }

  get next(): Token {
    return this.tokens[this.at]!;
  }

  private nextIs(kind: TokenKind): boolean {
    return this.next.kind === kind;
  }

  take(): Token {
    return this.tokens[this.at++]!;
  }

  fail(expected: string, token = this.next): never {
    throw new LlvmTextError(`expected ${expected} but found ${token.text || "the end"}`, token.line);
  }

  takes(text: string): boolean {
    const found = this.next.text === text && (this.next.kind === "word" || this.next.kind === "sign");
    if (found) this.at++;
    return found;
  }

  expect(text: string): void {
    if (!this.takes(text)) this.fail(text);
  }

  name(kind: TokenKind): string {
    if (this.next.kind !== kind) this.fail(`a ${kind} name`);
    return this.take().text;
  }

  integer(): number {
    return Number(this.name("number"));
  }

  /** Goes to the beginning of the next line. */
  skipLine(line = this.next.line): void {
    while (this.next.line === line && this.next.kind !== "end") this.at++;
  }

  /** What stands behind the last part that was read, in its line. */
  skipRest(): void {
    this.skipLine(this.tokens[this.at - 1]!.line);
  }

  /** The name of a block, where one begins here. */
  labelBefore(): string | undefined {
    const [name, colon] = [this.next, this.tokens[this.at + 1]!];
    if ((name.kind !== "word" && name.kind !== "number" && name.kind !== "text") || colon.text !== ":")
      return undefined;
    this.at += 2;
    return name.text;
  }

  skipWords(words: ReadonlySet<string>): void {
    while (this.next.kind === "word" && words.has(this.next.text)) this.at++;
  }

  skipFlags(): void {
    this.skipWords(FLAGS);
  }

  /** Everything up to `end`, with commas between. */
  list<T>(end: string, read: () => T): T[] {
    const items: T[] = [];
    if (this.takes(end)) return items;
    do items.push(read());
    while (this.takes(","));
    this.expect(end);
    return items;
  }

  type(): LlvmType {
    let type = this.simpleType();
    while (this.next.text === "(" && this.next.kind === "sign") type = this.functionType(type);
    return type;
  }

  private functionType(returns: LlvmType): LlvmType {
    this.expect("(");
    let variadic = false;
    const parameters = this.list(")", () => {
      variadic = this.takes("...");
      return variadic ? undefined : this.type();
    });
    return { kind: "function", returns, parameters: parameters.filter((type) => type !== undefined), variadic };
  }

  private simpleType(): LlvmType {
    const token = this.take();
    if (token.kind === "local") return this.namedType(token.text);
    if (token.kind === "sign") {
      if (token.text === "{") return this.struct("}", false);
      if (token.text === "[") return this.sequence("array", "]");
      if (token.text === "<") {
        if (!this.takes("{")) return this.sequence("vector", ">");
        const packed = this.struct("}", true);
        this.expect(">");
        return packed;
      }
    }
    const floating = FLOATING[token.text];
    if (floating) return { kind: "floating", bits: floating };
    if (/^i\d+$/.test(token.text)) return { kind: "integer", bits: Number(token.text.slice(1)) };
    if (token.text === "void") return { kind: "void" };
    if (token.text === "ptr") return { kind: "pointer", space: this.addressSpace() };
    if (token.text === "opaque" || token.text === "label" || token.text === "metadata")
      return { kind: "opaque", name: token.text };
    return this.fail("a type", token);
  }

  addressSpace(): number {
    if (!this.takes("addrspace")) return 0;
    this.expect("(");
    const space = this.integer();
    this.expect(")");
    return space;
  }

  private struct(end: string, packed: boolean): LlvmType {
    return { kind: "struct", fields: this.list(end, () => this.type()), packed };
  }

  private sequence(kind: "array" | "vector", end: string): LlvmType {
    const length = this.integer();
    this.expect("x");
    const of = this.type();
    this.expect(end);
    return { kind, length, of };
  }

  private namedType(name: string): LlvmType {
    const known = this.types.get(name);
    if (known) return known;
    const [place, here] = [this.typePlaces.get(name), this.at];
    if (place === undefined) this.fail(`a definition of %${name}`);
    this.at = place;
    const type = this.type();
    this.at = here;
    this.types.set(name, type);
    return type;
  }

  attributes(): Attributes {
    let byValue: LlvmType | undefined;
    while (this.next.kind === "word" && ATTRIBUTES.has(this.next.text)) {
      const { text } = this.take();
      if (text === "align" && this.nextIs("number")) this.at++;
      else if (this.takes("(")) {
        if (text === "byval") byValue = this.type();
        while (!this.takes(")")) this.at++;
      }
    }
    return { byValue };
  }

  value(): Value {
    const type = this.type();
    this.attributes();
    return { type, operand: this.operand(type) };
  }

  operand(type: LlvmType): Operand {
    const token = this.take();
    if (token.kind === "local" || token.kind === "global") return { kind: token.kind, name: token.text };
    if (token.kind === "text") return { kind: "bytes", bytes: bytesOf(token.text) };
    if (token.kind === "number") {
      if (type.kind === "floating") return { kind: "floating", value: floatingOf(token) };
      return { kind: "integer", value: BigInt(token.text) };
    }
    if (token.kind === "sign") return this.aggregate(token);
    if (token.text === "true" || token.text === "false")
      return { kind: "integer", value: token.text === "true" ? 1n : 0n };
    if (token.text === "null" || token.text === "zeroinitializer") return { kind: "zero" };
    if (token.text === "undef" || token.text === "poison" || token.text.startsWith("!")) return { kind: "undefined" };
    return { kind: "constant", instruction: this.constant(token) };
  }

  private aggregate(open: Token): Operand {
    const values = (end: string): Operand => ({ kind: "aggregate", items: this.list(end, () => this.value()) });
    if (open.text === "{") return values("}");
    if (open.text === "[") return values("]");
    if (open.text !== "<") this.fail("an operand", open);
    if (!this.takes("{")) return values(">");
    const packed = values("}");
    this.expect(">");
    return packed;
  }

  /** An instruction that LLVM evaluates while it links: its operands stand in parentheses. */
  private constant(token: Token): Instruction {
    this.skipFlags();
    if (token.text === "getelementptr") {
      this.expect("(");
      const of = this.type();
      this.expect(",");
      const [base, ...indexes] = this.list(")", () => {
        this.takes("inrange");
        return this.value();
      });
      return { kind: "address", of, base: base!, indexes };
    }
    if (isCast(token.text)) {
      this.expect("(");
      const value = this.value();
      this.expect("to");
      const to = this.type();
      this.expect(")");
      return { kind: "cast", operator: token.text, value, to };
    }
    const [left, right] = this.expectPair(token);
    return { kind: "binary", operator: token.text, left, right };
  }

  private expectPair(token: Token): [Value, Value] {
    if (!["add", "sub", "mul", "shl", "xor"].includes(token.text)) this.fail("an operand", token);
    this.expect("(");
    const pair = this.list(")", () => this.value());
    return [pair[0]!, pair[1]!];
  }
}
