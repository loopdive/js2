// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Replaces the macros in the tokens of a C program. */
import { refuse } from "./diagnostics.js";
import { type Token, tokensOf } from "./tokens.js";

export interface Macro {
  /** Absent for a macro that is written without parentheses. */
  readonly parameters?: readonly string[];
  /** `__VA_ARGS__` is the last parameter. */
  readonly variadic: boolean;
  readonly body: readonly Token[];
}

const REST = "__VA_ARGS__";
/** The text of a token that stands beside ## for an argument without tokens. */
const NOTHING = "";
const NONE: ReadonlySet<string> = new Set();

/** The macro of the tokens behind `#define`. */
export function macroOf([name, ...rest]: readonly Token[], directive: Token): readonly [string, Macro] {
  if (name?.kind !== "name") refuse("#define needs a name", name ?? directive);
  if (rest[0]?.text !== "(" || rest[0].spaced) return [name.text, { variadic: false, body: rest }];
  const end = rest.findIndex(({ text }) => text === ")");
  if (end < 0) refuse(`the parameters of ${name.text} do not end`, name);
  const names = rest.slice(1, end).filter(({ text }) => text !== ",");
  const variadic = names.at(-1)?.text === "...";
  const parameters = names.map(({ text }) => (text === "..." ? REST : text));
  return [name.text, { parameters, variadic, body: rest.slice(end + 1) }];
}

export class Macros {
  private readonly table = new Map<string, Macro>();

  define(name: string, macro: Macro): void {
    this.table.set(name, macro);
  }

  undefine(name: string): void {
    this.table.delete(name);
  }

  has(name: string): boolean {
    return this.table.has(name) || name === "__FILE__" || name === "__LINE__";
  }

  /** The tokens with every macro replaced, also in what a replacement gives. */
  replaced(tokens: readonly Token[]): Token[] {
    const waiting = [...tokens].reverse();
    const done: Token[] = [];
    for (let token = waiting.pop(); token; token = waiting.pop()) {
      const replacement = token.kind === "name" && !token.from?.has(token.text) && this.replacement(token, waiting);
      if (replacement) for (const next of replacement.reverse()) waiting.push(next);
      else done.push(token);
    }
    return done;
  }

  /** What stands for `token`; its arguments are taken from `waiting`, whose next token is the last. */
  private replacement(token: Token, waiting: Token[]): Token[] | undefined {
    if (token.text === "__LINE__") return [{ ...token, kind: "number", text: `${token.position.line}` }];
    if (token.text === "__FILE__") return [{ ...token, kind: "text", text: JSON.stringify(token.position.file) }];
    const macro = this.table.get(token.text);
    if (!macro) return undefined;
    let { body } = macro;
    if (macro.parameters) {
      if (waiting.at(-1)?.text !== "(") return undefined;
      body = this.withArguments(macro, argumentsOf(macro, token, waiting));
    }
    const { position, startsLine, spaced } = token;
    const from = new Set([...(token.from ?? NONE), token.text]);
    return joined(body).map((part, index) => ({
      ...part,
      position,
      startsLine: index === 0 && startsLine,
      spaced: index === 0 ? spaced : part.spaced,
      from: part.from ? new Set([...part.from, ...from]) : from,
    }));
  }

  private withArguments({ parameters, body }: Macro, given: readonly (readonly Token[])[]): Token[] {
    const argument = (token: Token | undefined): readonly Token[] | undefined =>
      token?.kind === "name" ? given[parameters!.indexOf(token.text)] : undefined;
    return body.flatMap((token, index) => {
      if (token.text === "#" && argument(body[index + 1])) return [];
      const own = argument(token);
      if (!own) return [token];
      const before = body[index - 1]?.text;
      if (before === "#") return [quoted(own, token)];
      // Beside ## an argument is used as it is written.
      const isJoined = before === "##" || body[index + 1]?.text === "##";
      if (isJoined) return own.length ? own : [{ ...token, text: NOTHING }];
      return this.replaced(own);
    });
  }
}

function argumentsOf({ parameters, variadic }: Macro, name: Token, waiting: Token[]): Token[][] {
  const given: Token[][] = [[]];
  waiting.pop();
  for (let depth = 1; ; ) {
    const token = waiting.pop();
    if (!token) refuse(`the arguments of ${name.text} do not end`, name);
    if (token.text === "(") depth++;
    if (token.text === ")" && --depth === 0) break;
    const separates = token.text === "," && depth === 1 && !(variadic && given.length === parameters!.length);
    if (separates) given.push([]);
    else given.at(-1)!.push(token);
  }
  if (parameters!.length === 0 && given[0]!.length === 0) return [];
  if (variadic && given.length === parameters!.length - 1) given.push([]);
  if (given.length !== parameters!.length)
    refuse(`${name.text} takes ${parameters!.length} arguments, got ${given.length}`, name);
  return given;
}

/** `#argument`: its spelling as a string. */
function quoted(argument: readonly Token[], at: Token): Token {
  const spelling = argument.map(({ text, spaced }, index) => (spaced && index > 0 ? ` ${text}` : text)).join("");
  return { ...at, kind: "text", text: `"${spelling.replace(/["\\]/g, "\\$&")}"` };
}

/** Makes one token of the two beside each `##`. */
function joined(body: readonly Token[]): readonly Token[] {
  if (!body.some(({ text }) => text === "##")) return body;
  const result: Token[] = [];
  for (let index = 0; index < body.length; index++) {
    const token = body[index]!;
    const [left, right] = [result.at(-1), body[index + 1]];
    if (token.text !== "##" || !left || !right) {
      if (token.text !== "##") result.push(token);
      continue;
    }
    result.pop();
    index++;
    // GCC and Clang take back the comma of `, ##__VA_ARGS__` where there are no arguments.
    const spelling = left.text === "," && right.text === NOTHING ? NOTHING : left.text + right.text;
    const { spaced } = left;
    if (spelling === NOTHING) result.push({ ...left, text: NOTHING });
    else result.push(...tokensOf(spelling, left.position.file).map((made) => ({ ...left, ...made, spaced })));
  }
  return result.filter(({ text }) => text !== NOTHING);
}
