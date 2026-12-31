// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Locate a complete match in [first, end). Bound work for long periodic
 * needles: the host's indexOf can recheck most of the needle at each byte. */
export function locate(text: string, part: string, first = 0, end = text.length, right = false): number {
  const size = part.length;
  if (end - first < size) return -1;
  if (!size) return right ? end : first;
  if (size < 64) {
    if (right) {
      const i = text.lastIndexOf(part, end - size);
      return i < first ? -1 : i;
    }
    const i = text.indexOf(part, first);
    return i + size > end ? -1 : i;
  }
  // KMP in search order. Reverse the indices, never the input buffers.
  const at = (i: number) => part.charCodeAt(right ? size - 1 - i : i);
  const borders = new Uint32Array(size);
  const advance = (matched: number, c: number) => {
    while (matched && at(matched) !== c) matched = borders[matched - 1]!;
    return matched + Number(at(matched) === c);
  };
  for (let i = 1; i < size; i++) borders[i] = advance(borders[i - 1]!, at(i));
  let matched = 0;
  for (let i = 0; i < end - first; i++) {
    const pos = right ? end - 1 - i : first + i;
    matched = advance(matched, text.charCodeAt(pos));
    if (matched === size) return right ? pos : pos + 1 - size;
  }
  return -1;
}

export function occurrences(text: string, part: string, first: number, end: number): number {
  if (!part) return Math.max(0, end - first + 1);
  let count = 0;
  while (first + part.length <= end) {
    const i = locate(text, part, first, end);
    if (i < 0) break;
    first = i + part.length;
    count++;
  }
  return count;
}
