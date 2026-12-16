// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { preparedFrameAdapterFixtures, sha256 } from "./helpers/prepared-frame-emission-fixtures.js";

// SHA-256 of each published module, taken on 24ed2677 (#7850 + #7873), before the #7886 adapter split, with this
// harness on that src. The split must keep every hash.
const PINNED: Readonly<Record<string, string>> = {
  "adapter-host-control": "4844ffb4dba87e92447287b4f1f63463254096f1acb584c42bee6b4fab20438e",
  "adapter-native-control": "2d41ecca8fa53e98600f8d480a5be3ac8fb45375aad251c552827fe3a5878000",
};

describe("#7886 prepared IR adapter output", () => {
  it("pins exactly the fixture set", () => {
    expect(Object.keys(preparedFrameAdapterFixtures).sort()).toEqual(Object.keys(PINNED).sort());
  });
  for (const [name, build] of Object.entries(preparedFrameAdapterFixtures)) {
    it(`${name} validates and keeps its pinned bytes`, () => {
      const bytes = build();
      expect(WebAssembly.validate(bytes)).toBe(true);
      expect(sha256(bytes)).toBe(PINNED[name]);
    });
  }
});
