// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) The bytes of a program's long texts, each once. A text that is part of another one, as the source of a
// function is part of the source of the function around it, is a place in that one.
//
// Every UTF-16 code unit is written as UTF-8 writes a character of that number, so half of a surrogate pair is
// possible too, and a text can begin and end at any unit.

/** The text of `units` code units in the `length` bytes from `offset`. */
export interface TextPlace {
  readonly offset: number;
  readonly length: number;
  readonly units: number;
}

export interface TextStore {
  readonly bytes: Uint8Array;
  readonly places: ReadonlyMap<string, TextPlace>;
}

export function storeTexts(texts: Iterable<string>): TextStore {
  const placed = new PlacedTexts();
  const starts = new Map<string, number>();
  for (const text of [...new Set(texts)].sort((a, b) => b.length - a.length))
    starts.set(text, placed.find(text) ?? placed.add(text));
  const { bytes, offsets } = encodeUnits(placed.joined());
  const places = new Map<string, TextPlace>();
  for (const [text, start] of starts) {
    const offset = offsets[start]!;
    places.set(text, { offset, length: offsets[start + text.length]! - offset, units: text.length });
  }
  return { bytes, places };
}

/** Texts are compared by pieces of this length first, so a text that is part of another has to be twice as long to be found. */
const PIECE = 16;
/** A piece that a text repeats is looked at in so many places. A text that is not found is only stored twice. */
const MOST_PLACES = 64;

/** Texts behind each other. Whether one is part of another takes a few lookups, not a search through all of them. */
class PlacedTexts {
  readonly #texts: string[] = [];
  readonly #pieces = new Map<string, { readonly text: string; readonly at: number; readonly start: number }[]>();
  #end = 0;

  add(text: string): number {
    const start = this.#end;
    this.#texts.push(text);
    this.#end += text.length;
    for (let at = 0; at + PIECE <= text.length; at += PIECE) {
      const piece = text.slice(at, at + PIECE);
      const places = this.#pieces.get(piece) ?? [];
      if (places.length < MOST_PLACES) places.push({ text, at, start: start + at });
      this.#pieces.set(piece, places);
    }
    return start;
  }

  /** Where `text` begins, if it is part of one text: a piece of that one is then among its first and its last units. */
  find(text: string): number | undefined {
    // The beginning or the end can be a long row of one character, which is in too many places.
    for (const from of [0, Math.max(0, text.length - 2 * PIECE + 1)])
      for (let skipped = from; skipped < from + PIECE; skipped++)
        for (const place of this.#pieces.get(text.slice(skipped, skipped + PIECE)) ?? [])
          if (place.at >= skipped && place.text.startsWith(text, place.at - skipped)) return place.start - skipped;
    return undefined;
  }

  joined(): string {
    return this.#texts.join("");
  }
}

/** The bytes of `text`, and where each unit of it and its end are in them. */
function encodeUnits(text: string): { readonly bytes: Uint8Array; readonly offsets: Uint32Array } {
  const bytes = new Uint8Array(3 * text.length);
  const offsets = new Uint32Array(text.length + 1);
  let end = 0;
  for (let at = 0; at < text.length; at++) {
    const unit = text.charCodeAt(at);
    if (unit < 0x80) bytes[end++] = unit;
    else {
      if (unit < 0x800) bytes[end++] = 0xc0 | (unit >> 6);
      else {
        bytes[end++] = 0xe0 | (unit >> 12);
        bytes[end++] = 0x80 | ((unit >> 6) & 0x3f);
      }
      bytes[end++] = 0x80 | (unit & 0x3f);
    }
    offsets[at + 1] = end;
  }
  return { bytes: bytes.slice(0, end), offsets };
}
