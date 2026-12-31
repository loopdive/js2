// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesOf } from "../src/runtime/page-values.js";
import { build, run, type Target } from "./helpers/web-page.js";

const PROGRAM = `
  export function read() {
    const value = indexedDB.open("test");
    if (value === null) return "hidden";
    return Array.isArray(value) ? value.join(",") : value.name;
  }
`;

afterEach(() => new Promise((resolve) => setImmediate(resolve)));

describe.each<Target>(["standalone", "linear"])("#9822 page returns on %s", (target) => {
  it("observes a tag once per return and checks a known node after it moves", async () => {
    let reads = 0;
    let tag = "Error";
    const changing = {
      get [Symbol.toStringTag]() {
        reads++;
        return tag;
      },
      name: "TypeError",
      message: "test",
      length: 1,
      0: "list",
    };
    let value: unknown = changing;
    const result = await build(PROGRAM, target, { allowJs: true, fileName: "program.js" });
    const { api, root, window } = run(result, { indexedDB: { open: () => value } });
    try {
      expect(api.read!()).toBe("TypeError");
      expect(reads).toBe(1);
      tag = "NodeList";
      expect(api.read!()).toBe("list");
      expect(reads).toBe(2);

      value = Object.defineProperty(["a", "b"], Symbol.toStringTag, {
        get() {
          throw new Error("An array needs no tag");
        },
      });
      expect(api.read!()).toBe("a,b");

      const input = window.document.createElement("input");
      input.name = "inside";
      value = input;
      root.append(input);
      expect(api.read!()).toBe("inside");
      window.document.body.append(input);
      expect(api.read!()).toBe("hidden");
      Object.defineProperty(input, Symbol.toStringTag, { value: "Storage" });
      expect(api.read!()).toBe("hidden");
      root.append(input);
      expect(api.read!()).toBe("inside");
    } finally {
      window.close();
    }
  }, 120_000);
});

it("copies byte results with the original slice arguments", () => {
  for (const value of [new Uint8Array([5]), new ArrayBuffer(1)]) {
    const slice = vi.spyOn(value, "slice");
    const copied = bytesOf(value)?.b;
    expect(copied).toEqual(value);
    expect(copied).not.toBe(value);
    expect(slice.mock.calls).toEqual(ArrayBuffer.isView(value) ? [[]] : [[0]]);
  }
});
