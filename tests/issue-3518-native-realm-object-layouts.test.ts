// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it } from "vitest";
import { setImmediate } from "node:timers/promises";
import { declareNativeRealmObjectLayouts } from "../src/backend/wasmgc/resources/native-realm-object-layouts.js";
import { realmLayoutFoundation } from "./helpers/native-realm-object-layouts.js";

afterEach(async () => {
  await setImmediate();
});

describe("realm carrier issuer boundaries", () => {
  it("rejects a nonstring key without coercion or allocation", () => {
    const f = realmLayoutFoundation(),
      before = structuredClone(f.module);
    let reads = 0;
    expect(() =>
      declareNativeRealmObjectLayouts(
        {
          toString() {
            reads++;
            return "realm-layout";
          },
        } as never,
        f.objects.object.key,
        f.objects.propMap.key,
      ),
    ).toThrow(/invalid declaration key/);
    expect(reads).toBe(0);
    expect(f.module).toEqual(before);
  });
});
