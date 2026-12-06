// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { preparedFrameEmissionFixtures, sha256 } from "./helpers/prepared-frame-emission-fixtures.js";

// SHA-256 of each published module, taken with the engine on main e327ab41
// (before the #7872 split). A refactor of the engine must keep every hash.
const PINNED: Readonly<Record<string, string>> = {
  "host-await": "cf7c1b0a0de2a2259f1eb9d80e39f59123513c34d7837f89f9c344942b1e2686",
  "host-control": "7b104dadef2504a62b0265191610678c6083984165234c4af3fd9c6816748d39",
  "native-await": "4cc2beffad67d9067dd600365e7c6018d111f5240595aa82af59672ed6c06952",
  "native-return": "cc5f93472ac8d9c26678edccbf78273cf6e33bfb5fa6b26f348750b7825f8d3f",
  "native-control": "40a9a7fa5ab096881983170bf8663c1b82437765510b92eaca3b2e7fb871bd15",
  // Taken on main b5158cde, before the split, with this harness on a copy of that src.
  "native-mark-handled": "bef538d4371a7bc956dd8187ecf59328c2a78494bf7abe8064b12544dd629114",
};

describe("#7872 prepared frame engine output", () => {
  it("pins exactly the fixture set", () => {
    expect(Object.keys(preparedFrameEmissionFixtures).sort()).toEqual(Object.keys(PINNED).sort());
  });
  for (const [name, build] of Object.entries(preparedFrameEmissionFixtures)) {
    it(`${name} validates and keeps its pinned bytes`, () => {
      const bytes = build();
      expect(WebAssembly.validate(bytes)).toBe(true);
      expect(sha256(bytes)).toBe(PINNED[name]);
    });
  }
});
