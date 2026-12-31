// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Follows the directives of a C program: the tokens that are left are those that the parser reads. */
import { constantOf, nonzero } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { parseExpression } from "./expression-parser.js";
import { Macros, macroOf } from "./macros.js";
import { deepMap } from "./syntax-walk.js";
import { type Token, tokensOf } from "./tokens.js";
import { LONG_LONG, UNSIGNED_LONG_LONG } from "./types.js";

export interface CSource {
  readonly name: string;
  readonly text: string;
}

/** Finds the file that `#include` names. `from` is the file with the directive; absent for a name in `<>`. */
export type FindInclude = (name: string, from: string | undefined) => CSource | undefined;

interface Condition {
  /** Whether the lines are part of the program now. */
  active: boolean;
  /** Whether a branch was already taken, so that no other one is. */
  taken: boolean;
}

export function preprocess(source: CSource, find: FindInclude, defines: Readonly<Record<string, string>>): Token[] {
  const files = new Preprocessor(find);
  const given = Object.entries(defines).map(([name, value]) => `#define ${name} ${value}\n`);
  files.read({ name: "<defines>", text: `#define __STDC__ 1\n${given.join("")}` });
  return files.read(source);
}

class Preprocessor {
  private readonly macros = new Macros();
  /** The files that ask to be read once. */
  private readonly once = new Set<string>();

  constructor(private readonly find: FindInclude) {}

  read({ name, text }: CSource): Token[] {
    if (this.once.has(name)) return [];
    const result: Token[] = [];
    const conditions: Condition[] = [];
    let plain: Token[] = [];
    for (const line of linesOf(tokensOf(text, name))) {
      const active = conditions.every((condition) => condition.active);
      if (line[0]!.text !== "#") {
        if (active) plain.push(...line);
        continue;
      }
      // A macro's arguments can go over lines, but not over a directive.
      for (const token of this.macros.replaced(plain)) result.push(token);
      plain = [];
      const [hash, directive, ...rest] = line;
      if (!directive) continue;
      if (this.condition(directive, rest, conditions)) continue;
      if (active) for (const token of this.directive(directive, rest, hash!)) result.push(token);
    }
    for (const token of this.macros.replaced(plain)) result.push(token);
    return result;
  }

  /** Whether the directive is one of those that leave lines out. */
  private condition(directive: Token, rest: readonly Token[], conditions: Condition[]): boolean {
    const outside = conditions.slice(0, -1).every(({ active }) => active);
    const current = conditions.at(-1);
    const begin = (holds: () => boolean): void => {
      const taken = conditions.every(({ active }) => active) && holds();
      conditions.push({ active: taken, taken });
    };
    const next = (holds: () => boolean): void => {
      if (!current) refuse(`#${directive.text} without #if`, directive);
      current.active = outside && !current.taken && holds();
      current.taken ||= current.active;
    };
    const isDefined = (): boolean => this.macros.has(rest[0]?.text ?? "");
    switch (directive.text) {
      case "if":
        begin(() => this.holds(rest, directive));
        return true;
      case "ifdef":
        begin(isDefined);
        return true;
      case "ifndef":
        begin(() => !isDefined());
        return true;
      case "elif":
        next(() => this.holds(rest, directive));
        return true;
      case "else":
        next(() => true);
        return true;
      case "endif":
        if (!conditions.pop()) refuse("#endif without #if", directive);
        return true;
      default:
        return false;
    }
  }

  private directive(directive: Token, rest: readonly Token[], hash: Token): Token[] {
    switch (directive.text) {
      case "define": {
        const [name, macro] = macroOf(rest, directive);
        this.macros.define(name, macro);
        return [];
      }
      case "undef":
        this.macros.undefine(rest[0]?.text ?? "");
        return [];
      case "include":
        return this.include(rest, directive);
      case "pragma":
        // The others, such as OpenMP's, allow an order of execution and do not ask for it.
        if (rest[0]?.text === "once") this.once.add(hash.position.file);
        return [];
      case "error":
        return refuse(`#error ${rest.map(({ text }) => text).join(" ")}`, directive);
      default:
        return refuse(`the directive #${directive.text} is not supported`, directive);
    }
  }

  private include(rest: readonly Token[], directive: Token): Token[] {
    const named = rest[0]?.kind === "text" || rest[0]?.text === "<" ? rest : this.macros.replaced(rest);
    const [first, ...others] = named;
    if (!first) refuse("#include needs a file", directive);
    const isText = first.kind === "text";
    const name = isText
      ? first.text.slice(1, -1)
      : others
          .slice(
            0,
            others.findIndex(({ text }) => text === ">"),
          )
          .map(({ text }) => text)
          .join("");
    const found = (isText && this.find(name, directive.position.file)) || this.find(name, undefined);
    if (!found) refuse(`the file ${name} was not found`, directive);
    return this.read(found);
  }

  private holds(tokens: readonly Token[], directive: Token): boolean {
    const number = (token: Token, value: boolean): Token => ({ ...token, kind: "number", text: value ? "1" : "0" });
    const asked: Token[] = [];
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      if (token.text !== "defined") {
        asked.push(token);
        continue;
      }
      const inParentheses = tokens[index + 1]?.text === "(";
      index += inParentheses ? 2 : 1;
      asked.push(number(token, this.macros.has(tokens[index]?.text ?? "")));
      if (inParentheses) index++;
    }
    // A name that is left is no macro, and counts as zero.
    const numbers = this.macros.replaced(asked).map((token) => (token.kind === "name" ? number(token, false) : token));
    const value = constantOf(WIDENED.expression(parseExpression(numbers, directive)));
    if (!value) refuse(`#${directive.text} needs a constant`, directive);
    return nonzero(value.value);
  }
}

/** `#if` calculates with the widest integers. */
const WIDENED = deepMap((node) =>
  node.kind === "number" && node.type.kind === "integer"
    ? { ...node, type: node.type.signed ? LONG_LONG : UNSIGNED_LONG_LONG }
    : undefined,
);

function linesOf(tokens: readonly Token[]): Token[][] {
  const lines: Token[][] = [];
  for (const token of tokens) {
    if (token.startsLine) lines.push([]);
    lines.at(-1)!.push(token);
  }
  return lines;
}
