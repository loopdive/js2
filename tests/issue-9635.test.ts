// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9635) react-dom asks `"unknown" === typeof x` of a value that can be a proxy: `typeof` never answers that.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";

it("compares `typeof` of proxies, also with a string that `typeof` never answers", async () => {
  const source = `
/** @param {any} x */
function kind(x) { return typeof x === "unknown" ? 1 : typeof x !== "unknown" ? 2 : 3; }
/** @returns {number} */
export function run() {
  const proxy = new Proxy({}, {});
  const callable = new Proxy(kind, {});
  const { proxy: revoked, revoke } = Proxy.revocable(kind, {});
  revoke();
  const names = [proxy, callable, revoked, null, 5].map((value) =>
    typeof value === "object" ? 1 : typeof value === "function" ? 2 : typeof value === "bigint" ? 3 : 4);
  return Number([kind(proxy), kind(5), ...names].join(""));
}`;
  const result = await compile(source, { fileName: "main.js", allowJs: true, ir: true, target: "standalone" });
  expect(result.success, JSON.stringify(result.errors.slice(0, 3))).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  expect((instance.exports.run as () => number)()).toBe(2212214);
}, 60_000);
