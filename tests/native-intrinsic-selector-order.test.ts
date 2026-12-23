// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8370) A program encodes a realm intrinsic by its index in NATIVE_INTRINSIC_SELECTORS. The part up to the second
// "%Object%" (`MUTABLE_OBJECT_SELECTOR`) stays as it is: a row inserted, moved or swapped there changes the bytes of
// every program that names a later one, and no other test notices. A new row goes after it, next to its family.
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { MUTABLE_OBJECT_SELECTOR, NATIVE_INTRINSIC_SELECTORS } from "../src/runtime/contracts/native-realm-catalog.js";

const PINNED = 454;
const SHA256 = "4fde7c97e2a0eb52c2b58a98b2750de5bb8248101c9ff2b2b3670a9086e3d7ea";

it("the selectors up to the second Object selector keep their place", () => {
  expect(MUTABLE_OBJECT_SELECTOR).toBe(PINNED - 1);
  const pinned = NATIVE_INTRINSIC_SELECTORS.slice(0, PINNED).join("\n");
  expect(createHash("sha256").update(pinned).digest("hex")).toBe(SHA256);
});
