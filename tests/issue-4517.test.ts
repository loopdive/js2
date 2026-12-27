// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4517 — a loop over the characters of a text runs once for each of them, whatever the text's length is and
// wherever in a longer text it lies.

import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
  export function hashStr(s: string): number {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  }
  export function hashTail(s: string, from: number): number {
    const v = s.substring(from);
    let h = 0;
    for (let i = 0; i < v.length; i++) h = (h * 31 + v.charCodeAt(i)) | 0;
    return h;
  }
`;

describe("#4517 a loop over the characters of a text", () => {
  it("answers as in Node", async () => {
    const [js2, node] = [await js2Exports(SOURCE), nodeExports(SOURCE)];
    const texts = ["", "a", "ab", "hello world", "héllo ☃ unicode", "\uffff\uffee\ufffd", "z".repeat(300)];
    for (const text of texts) expect(js2.hashStr!(text), text).toBe(node.hashStr!(text));
    const text = "The quick brown fox 0123456789!";
    for (const from of [0, 1, 7, text.length - 1, text.length]) {
      expect(js2.hashTail!(text, from), String(from)).toBe(node.hashTail!(text, from));
    }
  });
});
