// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Packs a text to about an eighth: again and again the most frequent pair of characters becomes one new character
 * ("Re-Pair"). The answer is the pairs, a separator and the text that is left. `unpackText` of ecma402-abstract/packed.js
 * reads it.
 */
import { FIRST_PAIR, SEPARATOR } from "./ecma402-abstract/pair-codes.js";

const FEWEST = 3;
const isSurrogate = (code) => code >= 0xd800 && code < 0xe000;
const pairKey = (first, second) => first * 0x10000 + second;

/** The places of each pair in a text whose characters can be joined. */
class Places {
  #byPair = new Map();
  /** The pairs by their number of places. A pair may stand in a list that its number has left. */
  #byCount = [];

  constructor(text) {
    this.codes = text.split("").map((character) => character.charCodeAt(0));
    this.before = this.codes.map((_, index) => index - 1);
    this.after = this.codes.map((_, index) => index + 1);
    this.codes.forEach((_, index) => this.#add(index));
  }

  /** The pair that begins at `index`; none has half of a character beyond U+FFFF. */
  #pairAt(index) {
    const second = this.codes[this.after[index]];
    if (index < 0 || second === undefined || isSurrogate(this.codes[index]) || isSurrogate(second)) return undefined;
    return pairKey(this.codes[index], second);
  }

  #add(index) {
    const pair = this.#pairAt(index);
    if (pair === undefined) return;
    if (!this.#byPair.has(pair)) this.#byPair.set(pair, new Set());
    const places = this.#byPair.get(pair).add(index);
    (this.#byCount[places.size] ??= new Set()).add(pair);
  }

  #remove(index) {
    this.#byPair.get(this.#pairAt(index))?.delete(index);
  }

  /** The pair with the most places, if it has enough. */
  mostFrequent() {
    for (let count = this.#byCount.length - 1; count >= FEWEST; count--) {
      for (const pair of this.#byCount[count] ?? []) {
        this.#byCount[count].delete(pair);
        const now = this.#byPair.get(pair).size;
        if (now === count) return pair;
        this.#byCount[now]?.add(pair);
      }
      this.#byCount.length = count;
    }
    return undefined;
  }

  /** Writes `code` for `pair` wherever it stands. */
  replace(pair, code) {
    for (const index of [...this.#byPair.get(pair)].sort((a, b) => a - b)) {
      // In "aaa" the second pair ends with the first.
      if (this.#pairAt(index) !== pair) continue;
      const previous = this.before[index];
      const second = this.after[index];
      for (const place of [previous, index, second]) this.#remove(place);
      this.codes[index] = code;
      this.codes[second] = undefined;
      this.after[index] = this.after[second];
      this.before[this.after[second]] = index;
      this.#add(previous);
      this.#add(index);
    }
  }

  text() {
    return textOf(this.codes.filter((code) => code !== undefined));
  }
}

const textOf = (codes) => codes.map((code) => String.fromCharCode(code)).join("");

export function packText(text) {
  if (/[\ue000-\uf8ff]/.test(text)) throw new Error("the text has characters for private use, which the pairs take");
  const places = new Places(text);
  const pairs = [];
  for (let code = FIRST_PAIR; code < SEPARATOR; code++) {
    const pair = places.mostFrequent();
    if (pair === undefined) break;
    pairs.push(Math.floor(pair / 0x10000), pair % 0x10000);
    places.replace(pair, code);
  }
  return textOf([...pairs, SEPARATOR]) + places.text();
}
