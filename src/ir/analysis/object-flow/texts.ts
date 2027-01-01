// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10885) The texts that a value can be, where those are a few that the program spells: `mode` in `run("fast")` and
 * `run("safe")` is one of two. `object[mode]` then means two properties, and `mode === "slow"` never holds. What the
 * language makes of such texts alone is found by doing it. Of a value that can be more of them, only what #9698 asks for
 * stays known (`leading-keys.ts`).
 */
import {
  exactly,
  join,
  type Known,
  type Leading,
  LEADING_KEYS,
  type LeadingKey,
  leadingOf,
  leadingText,
  NONE,
  only,
  type Share,
  STRING,
  textOf,
  type Type,
} from "./known.js";

/** The most texts that a value is told to be: an access tests for each, and each makes its readers due again. */
export const MOST_TEXTS = 8;
/** What is longer is no name, and no pattern that cuts one out. */
const LONGEST = 200;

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

/** What `text` has to do with each of the leading keys that it has to do with. */
export const sharesOf = (text: string): readonly Leading[] =>
  LEADING_KEYS.flatMap((key) => {
    const share = shareOf(text, key);
    return share ? [{ key, share }] : [];
  });

/** The same for a value of the type. */
export function leadingsOf(type: Type): readonly Leading[] {
  const text = textOf(type);
  if (text !== undefined) return sharesOf(text);
  const leading = leadingOf(type);
  return leading ? [leading] : [];
}

/** What a text is told to have to do with a key, unless nobody asks for that one. */
export const marksOf = ({ key, share }: Leading, unasked: ReadonlySet<LeadingKey>): readonly Known[] =>
  unasked.has(key) ? [] : [leadingText(key, share)];

/** What stays known of `types` where they are too many texts, or stand beside any other. Nobody asks for `unasked`. */
export function blurred(types: ReadonlySet<Type>, unasked: ReadonlySet<LeadingKey>): ReadonlySet<Type> {
  const texts = [...types].filter((type) => textOf(type) !== undefined);
  if (texts.length === 0 || (texts.length <= MOST_TEXTS && !types.has("string"))) return types;
  const shares = texts.flatMap(leadingsOf).flatMap((each) => marksOf(each, unasked));
  const others = [...types].filter((type) => textOf(type) === undefined);
  return join(only(...others), STRING, ...shares).types;
}

/** Whether `text` can be a name, or something that one is cut out of. One with blanks is there to be read. */
export const canBeName = (text: string): boolean => text.length <= LONGEST && !/\s/.test(text);

/** All texts that the value can be; none where it can be anything else. */
export function textsOf({ types, open }: Known): readonly string[] | undefined {
  const texts = [...types].map(textOf);
  return open || texts.length === 0 || texts.includes(undefined) ? undefined : (texts as string[]);
}

/** What `make` gives for each choice of one text from each of `parts`, where these are a few known ones. */
export function madeOfTexts(parts: readonly Known[], make: (...texts: string[]) => Known): Known | undefined {
  let choices: readonly (readonly string[])[] = [[]];
  for (const part of parts) {
    const texts = textsOf(part);
    if (!texts || texts.length * choices.length > MOST_TEXTS) return undefined;
    choices = choices.flatMap((before) => texts.map((text) => [...before, text]));
  }
  return join(NONE, ...choices.map((texts) => make(...texts)));
}
