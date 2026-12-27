// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #818: the callbacks of array methods, with parameters of a number type.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const compileAndRun = async (source: string) => (await js2Exports(source, { fileName: "test.ts" })).test!();

describe("#818 callbacks of array methods", () => {
  it("forEach with closure callback", async () => {
    const src = `
export function test(): f64 {
  var sum: f64 = 0;
  [10, 20, 30].forEach((value: f64) => {
    sum = sum + value;
  });
  return sum;
}`;
    expect(await compileAndRun(src)).toBe(60);
  });

  it("filter with closure callback", async () => {
    const src = `
export function test(): f64 {
  var result = [1, 2, 3, 4, 5].filter((v: f64) => v > 3);
  return result.length;
}`;
    expect(await compileAndRun(src)).toBe(2);
  });

  it("map with closure callback", async () => {
    const src = `
export function test(): f64 {
  var result = [1, 2, 3].map((v: f64) => v * 2);
  return result[0] + result[1] + result[2];
}`;
    expect(await compileAndRun(src)).toBe(12);
  });

  it("forEach with captured variable", async () => {
    const src = `
export function test(): f64 {
  var count: f64 = 0;
  var arr = [1, 2, 3];
  arr.forEach((v: f64) => {
    count = count + 1;
  });
  return count;
}`;
    expect(await compileAndRun(src)).toBe(3);
  });

  it("find with closure callback", async () => {
    const src = `
export function test(): f64 {
  var result = [10, 20, 30].find((v: f64) => v > 15);
  return result;
}`;
    expect(await compileAndRun(src)).toBe(20);
  });

  it("some with closure callback", async () => {
    const src = `
export function test(): f64 {
  var result = [1, 2, 3].some((v: f64) => v > 2);
  if (result) return 1;
  return 0;
}`;
    expect(await compileAndRun(src)).toBe(1);
  });

  it("every with closure callback", async () => {
    const src = `
export function test(): f64 {
  var result = [1, 2, 3].every((v: f64) => v > 0);
  if (result) return 1;
  return 0;
}`;
    expect(await compileAndRun(src)).toBe(1);
  });
});
