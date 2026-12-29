// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { build, run } from "./helpers/web-page.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const callbacks = `
export function invoke() {
  return indexedDB.cmp(function(first, middle, last) {
    return [this === document.body, arguments.length, first, middle === undefined, last].join(",");
  }, document.body);
}
export function fail() {
  try { indexedDB.open("test"); }
  catch (error) { return error.name + "/" + error.message; }
}
`;

for (const target of ["standalone", "linear"] as const) {
  it(`${target} writes page text without loading the iterator runtime`, async () => {
    await yieldToRpc();
    const result = await build('document.body.textContent = "Hallo";', target, {
      deferTopLevelInit: true,
      libraryLink: "static",
      emitWat: true,
    });
    expect(result.wat).toContain("__page_exchange");
    expect(result.wat).not.toContain("$__iterator_open");
    const page = run(result);
    try {
      expect(page.root.textContent).toBe("Hallo");
    } finally {
      page.window.close();
    }
  }, 120_000);

  it(`${target} keeps the receiver, argument positions and error fields across the page bridge`, async () => {
    await yieldToRpc();
    const result = await build(callbacks, target, { allowJs: true, fileName: "main.js" });
    const page = run(result, {
      indexedDB: {
        cmp(fn: (...args: unknown[]) => string, receiver: unknown) {
          return fn.call(receiver) + "/" + fn.call(receiver, "a", undefined, "c");
        },
        open() {
          throw new RangeError("outside");
        },
      },
    });
    try {
      expect(page.api.invoke!()).toBe("true,0,,true,/true,3,a,true,c");
      expect(page.api.fail!()).toBe("RangeError/outside");
    } finally {
      page.window.close();
    }
  }, 120_000);
}
