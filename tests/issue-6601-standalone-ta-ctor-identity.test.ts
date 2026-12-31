// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6601: a class whose state lives in a WeakMap, from another file, keeps its static `from` and `of`.

import { describe, expect, it } from "vitest";
import { answersOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
const slots = new WeakMap();
export class Box {
  constructor() {}
  get day() { const s = slots.get(this); return s ? s.day : -1; }
  static from(v) { const o = new Box(); slots.set(o, { day: v }); return o; }
  static of(v) { const o = new Box(); slots.set(o, { day: v + 100 }); return o; }
}
export const NS = { Box };
`;

const TYPED_ARRAY_AS_VALUE = `function seed(n) { const T = Int8Array; return T.of(1, 2, 3).length + n; }`;

const EXPECTED = {
  "NS.Box.from(18).day": "18",
  "NS.Box.of(18).day": "118",
  'Object.getOwnPropertyNames(NS.Box.from(18)).join(",")': "",
};

describe("#6601 static `from` and `of` of a class of another file", () => {
  it.each([
    ["with a typed array constructor as a value", TYPED_ARRAY_AS_VALUE, { ...EXPECTED, "seed(0)": "3" }],
    ["without one", "", EXPECTED],
  ])("answer %s", async (_, prelude, expected) => {
    const answers = await answersOfTwoFiles(PROVIDER, "NS", prelude, Object.keys(expected));
    expect(answers).toEqual(Object.values(expected));
  });
});
