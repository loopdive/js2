// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9421) One program may read a DataView with and without `littleEndian`. */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";

it.each(["standalone", "linear"] as const)("reads both byte orders in one program (%s)", async (target) => {
  const source = `export function f(order: number): number {
    const view = new DataView(new ArrayBuffer(4));
    view.setInt16(0, 1);
    view.setInt16(2, 1, order > 0);
    return view.getInt16(0) * 1000 + view.getInt16(2, order > 0) * 100 + view.getInt16(2);
  }`;
  const { binary, success, errors } = await compile(source, { target, ir: true });
  expect(success, JSON.stringify(errors)).toBe(true);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  const f = exports.f as (order: number) => number;
  expect([f(0), f(1)]).toEqual([1101, 1356]);
});
