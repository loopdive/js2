// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The lengths of Huffman codes for symbols that occur with given frequencies, none longer than a limit. The steps and the
 * ways to break a tie are those of zlib (`trees.c`, by Jean-loup Gailly), so that both choose the same codes.
 */

/** A heap of nodes, the rarest on top; of two as rare the one with fewer levels below it. */
class Heap {
  readonly #nodes: number[] = [];
  readonly #frequencies: Uint32Array;
  readonly #depths: Uint8Array;

  constructor(frequencies: Uint32Array, depths: Uint8Array) {
    this.#frequencies = frequencies;
    this.#depths = depths;
  }

  get size(): number {
    return this.#nodes.length;
  }

  get top(): number {
    return this.#nodes[0]!;
  }

  /** Without an order until {@link order}. */
  add(node: number): void {
    this.#nodes.push(node);
  }

  order(): void {
    for (let place = this.#nodes.length >> 1; place >= 1; place--) this.#sink(place);
  }

  take(): number {
    const { top } = this;
    const last = this.#nodes.pop()!;
    if (this.#nodes.length > 0) this.replaceTop(last);
    return top;
  }

  replaceTop(node: number): void {
    this.#nodes[0] = node;
    this.#sink(1);
  }

  #isBefore(a: number, b: number): boolean {
    const difference = this.#frequencies[a]! - this.#frequencies[b]!;
    return difference < 0 || (difference === 0 && this.#depths[a]! <= this.#depths[b]!);
  }

  /** `place` counts from 1. */
  #sink(place: number): void {
    const nodes = this.#nodes;
    const node = nodes[place - 1]!;
    let at = place;
    for (let child = at * 2; child <= nodes.length; child = at * 2) {
      if (child < nodes.length && this.#isBefore(nodes[child]!, nodes[child - 1]!)) child++;
      if (this.#isBefore(node, nodes[child - 1]!)) break;
      nodes[at - 1] = nodes[child - 1]!;
      at = child;
    }
    nodes[at - 1] = node;
  }
}

/** The code length of each of the symbols, 0 for one that does not occur. At least two get a code. */
export function codeLengths(occurrences: Uint32Array, longest: number): Uint8Array {
  const symbols = occurrences.length;
  const frequencies = new Uint32Array(2 * symbols + 1);
  frequencies.set(occurrences);
  const depths = new Uint8Array(2 * symbols + 1);
  const heap = new Heap(frequencies, depths);
  let last = -1;
  for (let symbol = 0; symbol < symbols; symbol++)
    if (occurrences[symbol]! > 0) {
      heap.add(symbol);
      last = symbol;
    }
  while (heap.size < 2) {
    const node = last < 2 ? ++last : 0;
    heap.add(node);
    frequencies[node] = 1;
  }
  heap.order();

  const parents = new Uint16Array(2 * symbols + 1);
  /** The nodes in the order in which the tree took them, the rarest first. */
  const taken: number[] = [];
  let root = symbols;
  for (; ; root++) {
    const [rarest, next] = [heap.take(), heap.top];
    taken.push(rarest, next);
    frequencies[root] = frequencies[rarest]! + frequencies[next]!;
    depths[root] = Math.max(depths[rarest]!, depths[next]!) + 1;
    parents[rarest] = root;
    parents[next] = root;
    heap.replaceTop(root);
    if (heap.size < 2) break;
  }
  return limited(taken.reverse(), parents, root, symbols, longest);
}

/** The lengths by the tree with `root`, whose other `nodes` come from the root down; too long ones become `longest`. */
function limited(nodes: number[], parents: Uint16Array, root: number, symbols: number, longest: number): Uint8Array {
  const levels = new Uint8Array(root + 1);
  const counts = new Uint16Array(longest + 1);
  let tooLong = 0;
  for (const node of nodes) {
    const level = levels[parents[node]!]! + 1;
    if (level > longest) tooLong++;
    levels[node] = Math.min(level, longest);
    if (node < symbols) counts[levels[node]!]!++;
  }
  if (tooLong > 0) {
    // A leaf goes down a level and takes one of the leaves that are too deep as its brother.
    for (; tooLong > 0; tooLong -= 2) {
      let level = longest - 1;
      while (counts[level] === 0) level--;
      counts[level]!--;
      counts[level + 1]! += 2;
      counts[longest]!--;
    }
    // The rarest symbols, which come last, get the longest codes.
    let level = longest;
    for (const node of nodes.reverse())
      if (node < symbols) {
        while (counts[level] === 0) level--;
        levels[node] = level;
        counts[level]!--;
      }
  }
  return levels.slice(0, symbols);
}
