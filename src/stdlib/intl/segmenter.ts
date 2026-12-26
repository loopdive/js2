// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9519 — Intl.Segmenter: the characters, words and sentences of a text. The rules for breaks are in ./text-breaks.ts. Chinese,
// Japanese and Thai have no spaces between words, and the library has no dictionary: each of their letters is a word.
import { defineMember, defineToStringTag } from "../shared/define-member.js";
import { type PropertyBag, getOption, getOptionsObject } from "../shared/get-option.js";
import {
  type SlotMap,
  ITERATOR,
  createObject,
  createSlotMap,
  requireSlots,
  setSlots,
  sliceText,
} from "../shared/intrinsics.js";
import { splitList } from "../shared/table.js";
import { SEGMENTER_LANGUAGES } from "./break-data.js";
import { createFromConstructor, nullClassBase } from "./construct.js";
import { iteratorPrototype, toOptions } from "./intrinsics.js";
import { canonicalizeLocaleList } from "./locale-list.js";
import { filterLocales, resolveLocale } from "./locale-match.js";
import { segmenterSlots } from "./slots.js";
import { graphemeEnd, hasWord, sentenceEnd, wordEnd } from "./text-breaks.js";

/** The locales with the default first. */
let locales: readonly string[] | undefined;
function availableLocales(): readonly string[] {
  return (locales ??= splitList(`en-US,${SEGMENTER_LANGUAGES}`, ","));
}

/** Both matchers are the same one here, so only the reading of the option and its errors count. */
function readLocaleMatcher(options: PropertyBag): void {
  getOption(options, "localeMatcher", ["lookup", "best fit"], "best fit");
}

/** The slots of an object of the kind Segments, and those of an iterator over it: `start` and `end` are the last segment. */
interface TextSlots {
  readonly text: string;
  readonly granularity: string;
  start: number;
  end: number;
}

const segmentsSlots = createSlotMap<TextSlots>();
const iteratorSlots = createSlotMap<TextSlots>();

/** Moves to the segment behind the last one. */
function advance(slots: TextSlots): void {
  const { text, granularity, end } = slots;
  slots.start = end;
  if (granularity === "grapheme") slots.end = graphemeEnd(text, end);
  else slots.end = granularity === "word" ? wordEnd(text, end) : sentenceEnd(text, end);
}

/** CreateSegmentDataObject. */
function segmentData({ text, granularity, start, end }: TextSlots): object {
  const segment = sliceText(text, start, end);
  return granularity === "word"
    ? { segment, index: start, input: text, isWordLike: hasWord(text, start, end) }
    : { segment, index: start, input: text };
}

/** A new object for `text` whose first segment has yet to be found. */
function createTextObject(slots: SlotMap<TextSlots>, prototype: object, text: string, granularity: string): object {
  const object = createObject(prototype);
  setSlots(slots, object, { text, granularity, start: 0, end: 0 });
  return object;
}

const { next } = {
  next(this: object): { value: object | undefined; done: boolean } {
    const slots = requireSlots(iteratorSlots, this, "segment iterator");
    if (slots.end >= slots.text.length) return { value: undefined, done: true };
    advance(slots);
    return { value: segmentData(slots), done: false };
  },
};

/** %SegmentIteratorPrototype%. */
const segmentIteratorPrototype: object = createObject(iteratorPrototype);
defineMember(segmentIteratorPrototype, "next", next);
defineToStringTag(segmentIteratorPrototype, "Segmenter String Iterator");

const { containing, [ITERATOR]: iterate } = {
  containing(this: object, index: unknown): object | undefined {
    const slots = requireSlots(segmentsSlots, this, "segments object");
    // ToIntegerOrInfinity: NaN is 0, and a part of a number behind the point does not count.
    const position = +(index as number) || 0;
    if (position <= -1 || position >= slots.text.length) return undefined;
    // The search goes on at the last answer, or starts again where the position is in front of it.
    if (position < slots.start) slots.end = 0;
    while (position >= slots.end) advance(slots);
    return segmentData(slots);
  },
  [ITERATOR](this: object): object {
    const { text, granularity } = requireSlots(segmentsSlots, this, "segments object");
    return createTextObject(iteratorSlots, segmentIteratorPrototype, text, granularity);
  },
};

/** %SegmentsPrototype%. */
const segmentsPrototype: object = {};
defineMember(segmentsPrototype, "containing", containing);
defineMember(segmentsPrototype, ITERATOR, iterate);

export class Segmenter extends nullClassBase {
  constructor(locales: unknown = undefined, options: unknown = undefined) {
    const segmenter = createFromConstructor(new.target, Segmenter.prototype);
    const requested = canonicalizeLocaleList(locales);
    const resolved = getOptionsObject(options);
    readLocaleMatcher(resolved);
    const granularity = getOption(resolved, "granularity", ["grapheme", "word", "sentence"], "grapheme");
    const { locale } = resolveLocale(availableLocales(), requested, [], resolved, () => ({}));
    setSlots(segmenterSlots, segmenter, { locale, granularity });
    return segmenter;
  }

  static supportedLocalesOf(locales: unknown, options: unknown = undefined): string[] {
    const requested = canonicalizeLocaleList(locales);
    readLocaleMatcher(toOptions(options));
    return filterLocales(availableLocales(), requested);
  }

  segment(input: unknown): object {
    const { granularity } = requireSlots(segmenterSlots, this, "Intl.Segmenter");
    return createTextObject(segmentsSlots, segmentsPrototype, `${input}`, granularity);
  }

  resolvedOptions(): { locale: string; granularity: string } {
    const { locale, granularity } = requireSlots(segmenterSlots, this, "Intl.Segmenter");
    return { locale, granularity };
  }
}
