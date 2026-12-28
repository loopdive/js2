// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's lexical analysis: names, numbers, strings, operators, and the indentation as tokens of its own. */
import { type PythonPosition, refuse } from "./diagnostics.js";

export type Token = { readonly position: PythonPosition } & (
  | { readonly kind: "name" | "operator"; readonly text: string }
  | {
      readonly kind: "int" | "float";
      readonly value: number;
      readonly text: string;
    }
  | { readonly kind: "bytes"; readonly value: string; readonly text: string }
  | { readonly kind: "str"; readonly value: string; readonly text: string }
  /** `source` is the text between the quotes, with its escapes, which starts at `inside`. */
  | {
      readonly kind: "format";
      readonly inside: PythonPosition;
      readonly source: string;
      readonly raw: boolean;
      readonly text: string;
    }
  | {
      readonly kind: "newline" | "indent" | "dedent" | "end";
      readonly text: string;
    }
);

const NAME = /[A-Za-z_][A-Za-z_0-9]*/y;
const NUMBER =
  /0[xX](?:_?[0-9a-fA-F])+|0[bB](?:_?[01])+|0[oO](?:_?[0-7])+|(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?/y;
const STRING_START = /([rRfFbBuU]{0,2})("""|'''|"|')/y;
const OPERATOR =
  /\*\*=|\/\/=|<<=|>>=|\.\.\.|\*\*|\/\/|<<|>>|<=|>=|==|!=|->|:=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|@=|[-+*\/%@&|^~<>()[\]{},:.;=]/y;
const ESCAPES: Readonly<Record<string, string>> = {
  "\n": "",
  "\\": "\\",
  "'": "'",
  '"': '"',
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};

/** Python's message for a text in triple quotes that has no end yet. */
export const UNTERMINATED_TEXT = "unterminated triple-quoted string literal";

/** Two characters in Python, but one in the UTF-16 of the tree. */
const ESCAPED_PAIR = /\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F]/;

/** The position after `text`, which starts at `position`. */
export function behind({ line, column }: PythonPosition, text: string): PythonPosition {
  const lines = text.split("\n");
  const { length } = lines.at(-1)!;
  return lines.length > 1 ? { line: line + lines.length - 1, column: length + 1 } : { line, column: column + length };
}

/** In a bytes literal each code unit holds one byte. Unicode escapes remain literal. */
export function unescaped(source: string, position: PythonPosition, bytes = false): string {
  if (!bytes && ESCAPED_PAIR.test(source))
    refuse("the two halves of a surrogate pair as escapes are not supported", { position });
  return source.replace(
    /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|([0-7]{1,3})|([\s\S]))/g,
    (all, hex, unit, octal, single) => {
      if (bytes && (unit || single === "u" || single === "N" || single === "U")) return all;
      if (hex ?? unit) return String.fromCharCode(Number.parseInt(hex ?? unit, 16));
      if (octal) {
        const value = Number.parseInt(octal, 8);
        return String.fromCharCode(bytes ? value & 255 : value);
      }
      if (single === "N" || single === "U" || single === "x" || single === "u")
        refuse(`the escape '${all}' is not supported`, { position });
      return ESCAPES[single] ?? all;
    },
  );
}

class Lexer {
  private readonly tokens: Token[] = [];
  private readonly indents = [0];
  private offset = 0;
  private line = 1;
  private lineStart = 0;
  /** The next character is the first of a logical line. */
  private startsLine = true;
  /** Inside brackets a line break means nothing. */
  private depth = 0;

  constructor(private readonly source: string) {}

  run(): readonly Token[] {
    while (this.offset < this.source.length) {
      if (this.startsLine && this.skipsBlankLine()) continue;
      this.startsLine = false;
      this.next();
    }
    if (this.tokens.length && this.tokens.at(-1)!.kind !== "newline")
      this.push({ kind: "newline", text: "end of line" });
    this.closeBlocks(0);
    this.push({ kind: "end", text: "end of file" });
    return this.tokens;
  }

  get position(): PythonPosition {
    return { line: this.line, column: this.offset - this.lineStart + 1 };
  }

  private push(token: Token extends infer T ? (T extends Token ? Omit<T, "position"> : never) : never): void {
    this.tokens.push({ ...token, position: this.position } as Token);
  }

  private match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.offset;
    return pattern.exec(this.source);
  }

  private advance(length: number): void {
    for (const end = this.offset + length; this.offset < end; ) {
      if (this.source[this.offset++] !== "\n") continue;
      this.line++;
      this.lineStart = this.offset;
    }
  }

  private closeBlocks(width: number): void {
    for (; this.indents.at(-1)! > width; this.indents.pop()) this.push({ kind: "dedent", text: "end of block" });
  }

  /** Reads the indentation of a line; true for a line without code. */
  private skipsBlankLine(): boolean {
    const blank = this.match(/[ \t\f\r]*(?:#[^\n]*)?(?:\n|$)/y);
    if (blank) {
      this.advance(blank[0].length);
      return true;
    }
    const indentation = this.match(/[ \t\f]*/y)![0];
    this.advance(indentation.length);
    if (indentation.includes("\t")) refuse("indentation with tabs is not supported", this);
    const width = indentation.length;
    if (width > this.indents.at(-1)!) {
      this.indents.push(width);
      this.push({ kind: "indent", text: "indentation" });
    }
    this.closeBlocks(width);
    if (width !== this.indents.at(-1)) refuse("unindent does not match any outer indentation level", this);
    return false;
  }

  private next(): void {
    const space = this.match(/(?:[ \t\f\r]|\\\r?\n|#[^\n]*)+/y);
    const string = this.match(STRING_START);
    const name = this.match(NAME);
    if (space) this.advance(space[0].length);
    else if (this.source[this.offset] === "\n") this.lineBreak();
    else if (string) this.string(string[1]!.toLowerCase(), string[2]!);
    else if (name) this.take({ kind: "name", text: name[0] });
    else if (this.match(/\.?\d/y)) this.number();
    else this.operator();
  }

  private lineBreak(): void {
    if (this.depth === 0) {
      this.push({ kind: "newline", text: "end of line" });
      this.startsLine = true;
    }
    this.advance(1);
  }

  private operator(): void {
    const operator = this.match(OPERATOR);
    if (!operator) refuse(`unexpected character '${this.source[this.offset]}'`, this);
    if ("([{".includes(operator[0])) this.depth++;
    if (")]}".includes(operator[0])) this.depth--;
    this.take({ kind: "operator", text: operator[0] });
  }

  private take(token: Parameters<Lexer["push"]>[0]): void {
    this.push(token);
    this.advance(token.text.length);
  }

  private number(): void {
    const text = this.match(NUMBER)![0];
    const digits = text.replaceAll("_", "");
    if (/^0\d/.test(digits) && /^\d+$/.test(digits) && Number(digits) !== 0)
      refuse("leading zeros in decimal integer literals are not permitted", this);
    if (/[A-Za-z_0-9]/.test(this.source[this.offset + text.length] ?? ""))
      refuse(`invalid number literal '${text}${this.source[this.offset + text.length]}'`, this);
    const isFloat = !/^0[xXbBoO]/.test(digits) && /[.eE]/.test(digits);
    this.take({ kind: isFloat ? "float" : "int", value: Number(digits), text });
  }

  private string(prefix: string, quote: string): void {
    const { position } = this;
    const bytes = prefix.includes("b");
    if (bytes && !["b", "br", "rb"].includes(prefix)) refuse("invalid bytes literal prefix", this);
    const start = this.offset + prefix.length + quote.length;
    let end = start;
    while (!this.source.startsWith(quote, end)) {
      if (end >= this.source.length || (quote.length === 1 && this.source[end] === "\n"))
        refuse(quote.length === 3 ? UNTERMINATED_TEXT : "unterminated string literal", this);
      end += this.source[end] === "\\" ? 2 : 1;
    }
    const source = this.source.slice(start, end);
    const text = this.source.slice(this.offset, end + quote.length);
    const raw = prefix.includes("r");
    if (bytes && source.includes("\0")) refuse("source code cannot contain null bytes", this);
    if (bytes && /\P{ASCII}/u.test(source)) refuse("bytes can only contain ASCII literal characters", this);
    this.take(
      prefix.includes("f")
        ? { kind: "format", inside: behind(position, this.source.slice(this.offset, start)), source, raw, text }
        : {
            kind: bytes ? "bytes" : "str",
            value: raw ? source : unescaped(source, position, bytes),
            text,
          },
    );
  }
}

export const tokenize = (source: string): readonly Token[] => new Lexer(source.replace(/\r\n?/g, "\n")).run();
