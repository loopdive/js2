// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#5186) A constructor that is called with and without `new`, in a program with a typed array.
import { describe, expect, it } from "vitest";
import { compile, wrapCompiledExports } from "../src/index.js";

describe("#5186: with and without `new`", () => {
  it("`new Ctor(...)` and `Ctor(...)`", async () => {
    // From `makeNativeError` in harness/nativeErrors.js of test262.
    const result = await compile(
      `
      function makeNativeError(Ctor: any, msg: string): any {
        let e: any;
        if (msg.length > 0) {
          e = new Ctor(msg);
        }
        if (msg.length > 1) {
          e = Ctor(msg);
        }
        return e;
      }

      const buf = new Int8Array(4);
      buf[0] = 1;

      export function test(): number {
        const made = makeNativeError(TypeError, "x"), called = makeNativeError(TypeError, "xy");
        return made instanceof TypeError && called instanceof TypeError && buf[0] === 1 ? 1 : 0;
      }
      `,
      { target: "standalone", nativeStrings: true } as never,
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect(wrapCompiledExports(result, instance).test!()).toBe(1);
  });
});
