// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9943) Which keys that the program does not spell can be one of those that lead from an ordinary object to one of the
 * language. (#9698) A text of the program that is one of them has a type of its own (`leadingText`), which goes where the
 * text goes: `keywords[word]` finds `Object.prototype.constructor` only where `word` can be that text. So has one that is
 * a piece of it or has more around it. Where the language makes a text of one in a way that the types do not follow, every
 * key can be that one from then on.
 */
import type ts from "typescript";
import { outermostParenthesized, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { isOperandUse } from "../../../shared/intrinsic-prototype-writes.js";
import { ts as api } from "../../../ts-api.js";
import type { CallLimit } from "./call-limit.js";
import { Fact, type Growth } from "./facts.js";
import {
  CHARACTER,
  isPrimitive,
  isText,
  join,
  type Known,
  LEADING_KEYS,
  type LeadingKey,
  leadingOf,
  leadingText,
  type Share,
  STRING,
} from "./known.js";

/**
 * The keys that can be one of them: all; (#10163) those of a JSON text, once the program parses one; or only those that
 * the analysis knows nothing of, as code outside may have the text.
 */
type Reach = "all" | "JSON" | "open";

/**
 * How far the analysis follows the texts: as their types tell; (#10719) "strictly", where a key counts that the program
 * can make of its pieces or cut out of a longer text, although it has no text that is all of it; or not at all.
 */
export type FollowedTexts = "types" | "strictly" | "none";

/** Whether `text` holds the characters of `key` in their order, also with others between them, as `con-structor` does. */
function isAround(text: string, key: LeadingKey): boolean {
  const lower = text.toLowerCase();
  let end = 0;
  return [...key].every((char) => (end = lower.indexOf(char, end) + 1) > 0);
}

/** What a text of the program has to do with the key. One with blanks is there to be read, not to be a name. */
function shareOf(text: string, key: LeadingKey): Share | undefined {
  if (text === key) return "all";
  if (text.length > 1 && key.includes(text)) return "piece";
  return !/\s/.test(text) && isAround(text, key) ? "around" : undefined;
}

const canHaveText = ({ types, open }: Known): boolean =>
  open !== undefined || [...types].some((type) => isText(type) || !isPrimitive(type));

/** The text that the language puts together from `parts`; `canBe`: whether what the program spells of it allows the key. */
function textOfParts(parts: readonly Known[], canBe: (key: LeadingKey) => boolean): Known {
  const found = parts.flatMap(({ types }) => [...types].map(leadingOf));
  const isOfTexts = parts.every(canHaveText);
  const of = (key: LeadingKey): readonly Known[] => {
    const shares = new Set(found.filter((each) => each?.key === key).map((each) => each!.share));
    const hasPiece = shares.has("piece");
    const texts: Known[] = [];
    if (isOfTexts && (hasPiece || shares.has("all")) && canBe(key)) texts.push(leadingText(key));
    if (shares.has("all") || shares.has("around")) texts.push(leadingText(key, "around"));
    if (hasPiece) texts.push(leadingText(key, "piece"));
    return texts;
  };
  return join(STRING, ...LEADING_KEYS.flatMap(of));
}

/** Whether the text of `key` can begin, or with "endsWith" end, with what `+` adds at that side of `node`. */
function canBeAt(side: "startsWith" | "endsWith", node: ts.Expression, key: LeadingKey): boolean {
  const part = skipOuterExpressions(node);
  if (api.isConditionalExpression(part))
    return [part.whenTrue, part.whenFalse].some((each) => canBeAt(side, each, key));
  if (api.isBinaryExpression(part) && part.operatorToken.kind === api.SyntaxKind.PlusToken)
    return canBeAt(side, side === "startsWith" ? part.left : part.right, key);
  return !api.isStringLiteralLike(part) || key[side](part.text);
}

/** What `sum` gives for `parts` where that is a text. */
export const textOfSum = (parts: readonly Known[], { left, right }: ts.BinaryExpression): Known =>
  textOfParts(parts, (key) => canBeAt("startsWith", left, key) && canBeAt("endsWith", right, key));

export const textOfTemplate = (parts: readonly Known[], { head, templateSpans }: ts.TemplateExpression): Known =>
  textOfParts(parts, (key) => key.startsWith(head.text) && key.endsWith(templateSpans.at(-1)!.literal.text));

export class LeadingKeys {
  readonly #given: Record<Reach, Set<LeadingKey>> = { all: new Set(), JSON: new Set(), open: new Set() };
  readonly #changed: Fact;
  /** (#10719) Those of which the program has a piece, or a text around them, although perhaps never the whole key. */
  readonly #inParts = new Set<LeadingKey>();
  #parsesJson = false;
  #isUnguarded = false;

  /**
   * `texts`: "none" in an audit that asks for itself which keys lead on. (#9591) `guardsKeys`: an access in the
   * program's own code finds none of the language's objects under a key that it does not spell (#9190).
   */
  constructor(
    growth: Growth,
    private readonly limit: CallLimit,
    private readonly texts: FollowedTexts,
    private readonly guardsKeys: boolean,
  ) {
    this.#changed = new Fact(growth);
    if (texts === "strictly") for (const key of LEADING_KEYS) this.give(key, "open");
  }

  get areFollowed(): boolean {
    return this.texts !== "none";
  }

  /** Whether a key that the program does not spell can be this one, although its type does not say so. */
  canBe(key: LeadingKey): boolean {
    this.#changed.read();
    if (this.guardsKeys && !this.#isUnguarded) return false;
    return this.#given.all.has(key) || (this.#parsesJson && this.#given.JSON.has(key));
  }

  readonly #isApart = (key: LeadingKey): boolean => !this.canBe(key) && this.#given.open.has(key);

  /** Whether any counts apart. If not, no text has a type that something can lose. */
  get hasApart(): boolean {
    return LEADING_KEYS.some(this.#isApart);
  }

  /**
   * Those of `keys` that count apart from a key which the program does not spell: none that it never has as a text, nor
   * one that such a key stands for. It does for all in an analysis that may not follow them, as one that did found no end.
   */
  apart(keys: readonly LeadingKey[] = LEADING_KEYS): readonly LeadingKey[] {
    const apart = keys.filter(this.#isApart);
    if (apart.length === 0 || this.limit.followKey()) return apart;
    for (const key of apart) this.give(key, "all");
    return [];
  }

  /** (#10719) The program may make this one of its texts: from then on it counts as if the program had it whole. */
  giveFromParts(key: LeadingKey): void {
    if (this.#inParts.has(key)) this.give(key, "open");
  }

  give(key: LeadingKey, reach: Reach): void {
    // The types tell nothing where a guard is in the way of nearly every key.
    const given = this.#given[this.guardsKeys && reach === "open" ? "all" : reach];
    if (given.has(key)) return;
    given.add(key);
    this.#changed.changed();
  }

  /**
   * The language makes a text of these, and the types do not say which. `fromPieces`: it can also put pieces together.
   * What is cut out of a piece is not followed.
   */
  lose({ types }: Known, fromPieces = false): void {
    for (const type of types) {
      const { key, share } = leadingOf(type) ?? {};
      if (key && (fromPieces || share !== "piece")) this.give(key, "all");
    }
  }

  /** (#9591) A function of the language, or code outside, uses a key that the program does not spell: no guard is there. */
  useUnguarded(): void {
    if (this.#isUnguarded) return;
    this.#isUnguarded = true;
    if (this.guardsKeys) this.#changed.changed();
  }

  parseJson(): void {
    if (this.#parsesJson) return;
    this.#parsesJson = true;
    if (this.#given.JSON.size > 0) this.#changed.changed();
  }

  /** The value of a text in the program. One that is only compared or spells a key right there leads nowhere. */
  ofLiteral(node: ts.StringLiteralLike): Known {
    const use = outermostParenthesized(node);
    const { parent } = use;
    const isKey = api.isElementAccessExpression(parent) && parent.argumentExpression === use;
    const isUsedHere = isKey || isOperandUse(parent) || api.isCaseClause(parent);
    return isUsedHere ? STRING : this.ofText(node.text);
  }

  /**
   * The same for a part of a template, the source of a pattern and the name of a function. Only where the program has the
   * whole key as a text, those near it count.
   */
  ofText(text: string): Known {
    if (text.length < 2) return CHARACTER;
    if (!this.areFollowed) return STRING;
    for (const key of LEADING_KEYS)
      if (text === key) this.give(key, "open");
      else if (text.includes(`"${key}"`)) this.give(key, "JSON");
    // Where a key that is not spelled stands for this one, nobody asks for the type.
    const shared = LEADING_KEYS.filter((key) => shareOf(text, key));
    for (const key of shared) this.#inParts.add(key);
    return join(STRING, ...this.apart(shared).map((key) => leadingText(key, shareOf(text, key))));
  }
}
