// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8370) A program encodes a realm intrinsic by its index in NATIVE_INTRINSIC_SELECTORS. A row inserted, moved or
// swapped inside the list changes the bytes of every program that names a later one, and no other test notices.
// New rows go at the end; then nothing here changes. Raise PINNED (and the hash) to cover them as well.
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { NATIVE_INTRINSIC_SELECTORS } from "../src/runtime/contracts/native-realm-catalog.js";

const PINNED = 522;
const SHA256 = "347df13b64ce2aec6b786692b0ae747084b5acb3bb010d86df03e13797ca91f5";

it("the realm's selectors keep their place: a new intrinsic is appended", () => {
  const pinned = NATIVE_INTRINSIC_SELECTORS.slice(0, PINNED).join("\n");
  expect(createHash("sha256").update(pinned).digest("hex")).toBe(SHA256);
});
