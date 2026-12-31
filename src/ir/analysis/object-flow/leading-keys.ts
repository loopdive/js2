// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9943) Which keys that the program does not spell can be one of those that lead from an ordinary object to one of the
 * language. (#9698) A text of the program that is one of them has a type of its own (`leadingText`), which goes where the
 * text goes: `keywords[word]` finds `Object.prototype.constructor` only where `word` can be that text. Of a text that
 * is made of it, the types say nothing any more, so every key can be that one from then on.
 */
import type ts from "typescript";
import { outermostParenthesized, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { isOperandUse } from "../../../shared/intrinsic-prototype-writes.js";
import { ts as api } from "../../../ts-api.js";
import { Fact, type Growth } from "./facts.js";
import { type Known, LEADING_KEYS, leadingKeyOf, type LeadingKey } from "./known.js";

/**
 * The keys that can be one of them: all; (#10163) those of a JSON text, once the program parses one; or only those that
 * the analysis knows nothing of, as code outside may have the text.
 */
type Reach = "all" | "JSON" | "open";

/** (#9943) Those that the text can be later, itself or as a JSON text, where it is not only compared or spells one here. */
export function leadingKeysIn(
  text: ts.StringLiteralLike,
): { readonly keys: readonly LeadingKey[]; readonly reach: Exclude<Reach, "all"> } | undefined {
  const own = LEADING_KEYS.filter((key) => text.text === key);
  const keys = own.length > 0 ? own : LEADING_KEYS.filter((key) => text.text.includes(`"${key}"`));
  if (keys.length === 0) return undefined;
  const { parent } = outermostParenthesized(text);
  const isUsedHere = isOperandUse(parent) || api.isCaseClause(parent) || api.isElementAccessExpression(parent);
  return isUsedHere ? undefined : { keys, reach: own.length > 0 ? "open" : "JSON" };
}

/** Whether the text of `key` can begin, or with "endsWith" end, with what `+` adds at that side of `node`. */
function canBeAt(side: "startsWith" | "endsWith", node: ts.Expression, key: LeadingKey): boolean {
  const part = skipOuterExpressions(node);
  if (api.isConditionalExpression(part))
    return [part.whenTrue, part.whenFalse].some((each) => canBeAt(side, each, key));
  return !api.isStringLiteralLike(part) || key[side](part.text);
}

export class LeadingKeys {
  readonly #given: Record<Reach, Set<LeadingKey>> = { all: new Set(), JSON: new Set(), open: new Set() };
  readonly #changed: Fact;
  #parsesJson = false;

  constructor(growth: Growth) {
    this.#changed = new Fact(growth);
  }

  /** Whether a key that the program does not spell can be this one, although its type does not say so. */
  canBe(key: LeadingKey): boolean {
    this.#changed.read();
    return this.#given.all.has(key) || (this.#parsesJson && this.#given.JSON.has(key));
  }

  /** What a key can be that the analysis knows nothing of, or that is the text of an object. */
  ofUnknown(): readonly LeadingKey[] {
    this.#changed.read();
    return [...this.#given.open];
  }

  give(key: LeadingKey, reach: Reach): void {
    const given = this.#given[reach];
    if (given.has(key)) return;
    given.add(key);
    this.#changed.changed();
  }

  parseJson(): void {
    if (this.#parsesJson) return;
    this.#parsesJson = true;
    if (this.#given.JSON.size > 0) this.#changed.changed();
  }

  /**
   * The language gives `result`, where that has a text a new one, for `parts`. Its types then do not say which it is.
   * `sum`: the `+` that does so.
   */
  makeText(parts: Known, result: Known, sum?: Pick<ts.BinaryExpression, "left" | "right">): void {
    if (!result.types.has("string")) return;
    for (const type of parts.types) {
      const key = leadingKeyOf(type);
      if (!key || result.types.has(type)) continue;
      if (!sum || (canBeAt("startsWith", sum.left, key) && canBeAt("endsWith", sum.right, key))) this.give(key, "all");
    }
  }
}
