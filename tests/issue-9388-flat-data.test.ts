// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9388) The words of plain data, in a module of its own: the test needs it as a process starts it. */
import { describe, expect, it, vi } from "vitest";

describe("#9388 plain data as words", () => {
  it("keeps what follows a long part, wherever that part ends in the room there is", async () => {
    // A fresh module: the room only grows, so an earlier function would hide the place.
    for (let length = 21_810; length <= 21_845; length += 5) {
      vi.resetModules();
      const { flatBytes, flatData } = await import("../src/ir/function-objects/flat-data.js");
      const fields = { numbered: new Set<string>(), repeated: new Set<string>() };
      const tail = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i + 0.5]));
      const value = { long: Array.from({ length }, (_, i) => i + 0.5), ...tail };
      const back = flatData(
        flatBytes(value, fields, () => undefined),
        fields,
        () => undefined,
      );
      expect(back).toStrictEqual(value);
    }
  });
});
