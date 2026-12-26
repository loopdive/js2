// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../../src/ts-api.ts";

export interface Wrap {
  readonly node: ts.Node;
  readonly before: string;
  readonly after: string;
}

/** `source` with text around some of its nodes. Of two wraps of one node, the later stands inside. */
export function wrappedSource(source: string, wraps: readonly Wrap[]): string {
  const marks = wraps.flatMap(({ node, before, after }, index) => [
    { at: node.getStart(), length: node.getWidth(), index, text: before },
    { at: node.end, length: -node.getWidth(), index: -index, text: after },
  ]);
  // Where one ends, the next begins; and the longer one is outside.
  marks.sort(
    (a, b) => a.at - b.at || Math.sign(a.length) - Math.sign(b.length) || b.length - a.length || a.index - b.index,
  );
  let [out, from] = ["", 0];
  for (const { at, text } of marks) {
    out += source.slice(from, at) + text;
    from = at;
  }
  return out + source.slice(from);
}
