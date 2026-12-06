// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import {
  preparedFrameSourceFixtures,
  preparedGeneratorFrameFixtures,
  sha256,
} from "./helpers/prepared-frame-emission-fixtures.js";

// SHA-256 of each published module. The source pins were taken on 18ae4124 (#7850 + #7872), before the #7873
// dispatch split, with this harness on a copy of that src. The generator pins have no base: taken on #7873's head.
const PINNED: Readonly<Record<string, string>> = {
  "native-source-two": "16a19dee2e60b1594623f5663e5e62c40704f3a183891d37144a2430cfcbfe61",
  "native-source-live": "b6ed7c7b0607d2d956f098dbbafacd6d0a15ecf3d49e1f27091b692f47762e5c",
  "native-source-void": "7ef6287db7d5ba5319f11252d702eb103ead813c670b13d85694c4ca73748f71",
  "host-source-two": "c8c16fcea3d9e7359ee76fc23101649084e05b7fa4644047ffafa024cb6b5750",
  "host-source-call": "3b0a4c0a6816fb0fb0e181b01de6876ea4cd0c34a79d9a1149e7f3c53038747e",
  "host-source-void": "b48f191540f4cb120103b5459e13414d8f8803b9bcd6ed197d93b47188f837e5",
  "generator-yield": "ca763c600be9d7330f5b23fe186e1a4617b9c17845766f9f91944216b9726110",
  "generator-control": "20e61933a4b781d7bb4c8f280ebf92569626166e248c10f419f2936d7d0a2019",
};

describe("#7873 prepared frame engine output", () => {
  const fixtures = { ...preparedFrameSourceFixtures, ...preparedGeneratorFrameFixtures };
  it("pins exactly the fixture set", () => {
    expect(Object.keys(fixtures).sort()).toEqual(Object.keys(PINNED).sort());
  });
  for (const [name, build] of Object.entries(fixtures)) {
    it(`${name} validates and keeps its pinned bytes`, () => {
      const bytes = build();
      expect(WebAssembly.validate(bytes)).toBe(true);
      expect(sha256(bytes)).toBe(PINNED[name]);
    });
  }
});
