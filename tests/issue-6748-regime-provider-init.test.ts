// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6748: a class of another file, and a file whose top level throws.
import { expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

it("#6748 a throw at the top level of another file reaches whoever starts the program", async () => {
  const provider = "const box = null;\nexport const value = box.missing;";
  await expect(exportsOfTwoFiles(provider, "value", "export const run = () => value;")).rejects.toThrow();
});

it("#6748 constructs, reads an accessor, and calls static and instance methods", async () => {
  const provider = `
class Clock {
  constructor(h) { this._h = h; }
  get hour() { return this._h; }
  plus(n) { return new Clock(this._h + n); }
  static from(h) { return new Clock(h * 10); }
}
export const NS = { Clock };`;
  const exports = await exportsOfTwoFiles(
    provider,
    "NS",
    `export function ctorHour() { return new NS.Clock(7).hour; }
export function methodHour() { return new NS.Clock(7).plus(2).hour; }
export function staticHour() { return NS.Clock.from(4).hour; }`,
  );
  expect([exports.ctorHour!(), exports.methodHour!(), exports.staticHour!()]).toEqual([7, 9, 40]);
});
