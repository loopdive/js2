// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { libraryText, wholeModules } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";

function checkGroup(group: object): number {
  expect(Object.getPrototypeOf(group)).toBeNull();
  expect(Object.isExtensible(group)).toBe(true);
  let count = 0;
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(group))) {
    const nested = typeof descriptor.value === "object";
    expect(descriptor).toMatchObject({ enumerable: true, configurable: nested, writable: nested });
    count += nested ? checkGroup(descriptor.value) : 1;
  }
  return count;
}

it("shares Node's null-prototype constants with os and zlib and protects only the values", () => {
  const modules = wholeModules(["constants", "os", "zlib"]);
  const text = libraryText(SHIPPED_LIBRARY, modules, () => true);
  const gaps: string[] = [];
  const load = runInNewContext(`(${text})`)(gaps, "/");
  const constants = load.library.internalBinding("constants");
  expect(Object.keys(constants)).toEqual(["os", "fs", "crypto", "zlib", "trace", "internal"]);
  expect(checkGroup(constants)).toBe(440);
  expect(constants.internal).toEqual({ EXTENSIONLESS_FORMAT_JAVASCRIPT: 0, EXTENSIONLESS_FORMAT_WASM: 1 });
  expect(constants.trace.TRACE_EVENT_PHASE_BEGIN).toBe("B".charCodeAt(0));
  expect(constants.trace.TRACE_EVENT_PHASE_LINK_IDS).toBe("=".charCodeAt(0));
  expect(load("constants").OPENSSL_VERSION_NUMBER).toBe(810549408);
  expect(load("os").constants).toBe(constants.os);
  expect(load("zlib").constants).toBe(constants.zlib);
  expect(constants.zlib).toMatchObject({ ZLIB_VERNUM: 5120, BROTLI_DECODER_ERROR_COMPOUND_DICTIONARY: -18 });
  expect(gaps).toEqual([]);
});
