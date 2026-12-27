// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3734 i32 array elements (shape)", () => {
  itAnswersAsNode([
    [
      "bench src",
      `export function bench_array(): number {
  const arr: number[] = [];
  for (let i = 0; i < 10000; i++) arr.push(i);
  let total = 0;
  for (let i = 0; i < arr.length; i++) total = total + arr[i];
  return total;
}`,
      { bench_array: [] },
    ],
    [
      "a SAFE narrowed read uses i32 length directly and widens only the in-bounds element",
      `export function read(index: number): number {
      const arr: number[] = [];
      for (let i = 0; i < 8; i++) arr.push(i);
      return arr[index];
    }`,
      { read: [3] },
    ],
    [
      "`arr[i] = <exact int32>` element store narrows",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 20; i++) arr.push(0);
      for (let i = 0; i < 20; i++) arr[i] = (i * 3) | 0;
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "a bitwise-coerced accumulator is an exact int32",
      `export function f(): number {
      const arr: number[] = [];
      let s = 0;
      for (let i = 0; i < 40; i++) { s = (s + i) | 0; arr.push(s); }
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "an aliased local is still the same closed group",
      `export function f(): number {
      const arr: number[] = [];
      const b = arr;
      for (let i = 0; i < 15; i++) b.push((i * 2) | 0);
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "reading an element inside a larger expression is a READ, not a store",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 8; i++) arr.push(i);
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i] * 2;
      return t;
    }`,
      { f: [] },
    ],
    [
      "a fractional push keeps f64",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 50; i++) arr.push(i + 0.5);
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "ONE fractional element store among int pushes keeps f64",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 50; i++) arr.push(i);
      arr[3] = 0.25;
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "a literal past 2^31 keeps f64",
      `export function f(): number {
      const arr: number[] = [];
      arr.push(2147483648);
      arr.push(1);
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "`-0` keeps f64 (an i32 element would collapse it to +0)",
      `export function f(): number {
      const arr: number[] = [];
      arr.push(-0);
      arr.push(1);
      return 1 / arr[0] + arr[1];
    }`,
      { f: [] },
    ],
    [
      "a compound element store keeps f64 (the stored value is not modelled)",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 20; i++) arr.push(i);
      for (let i = 0; i < 20; i++) arr[i] += 1;
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "an element increment keeps f64",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 20; i++) arr.push(i);
      for (let i = 0; i < 20; i++) arr[i]++;
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "escaping into a call keeps f64 (the callee could store anything)",
      `function sum(xs: number[]): number {
      let t = 0;
      for (let i = 0; i < xs.length; i++) t = t + xs[i];
      return t;
    }
    export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 30; i++) arr.push(i);
      return sum(arr);
    }`,
      { f: [] },
    ],
    [
      "escaping via return keeps f64",
      `export function g(): number[] {
      const arr: number[] = [];
      for (let i = 0; i < 10; i++) arr.push(i);
      return arr;
    }
    export function f(): number {
      const xs = g();
      let t = 0;
      for (let i = 0; i < xs.length; i++) t = t + xs[i];
      return t;
    }`,
      { g: [], f: [] },
    ],
    [
      "escaping into a closure keeps f64",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 10; i++) arr.push(i);
      const grab = (): number => arr[2];
      return grab() + arr[3];
    }`,
      { f: [] },
    ],
    [
      "for-of iteration keeps f64 (the loop variable's slot is element-typed)",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 20; i++) arr.push(i);
      let t = 0;
      for (const x of arr) t = t + x;
      return t;
    }`,
      { f: [] },
    ],
    [
      "negative integers",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 40; i++) arr.push((0 - i) | 0);
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "values that wrap past 2^31 via ToInt32",
      `export function f(): number {
      const arr: number[] = [];
      arr.push(2147483648 | 0);
      arr.push(3000000000 | 0);
      arr.push(4294967295 | 0);
      arr.push(7);
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t;
    }`,
      { f: [] },
    ],
    [
      "growth past the initial capacity",
      `export function f(): number {
      const arr: number[] = [];
      for (let i = 0; i < 1000; i++) arr.push(i);
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t + arr.length;
    }`,
      { f: [] },
    ],
    [
      "push in expression position returns the new length",
      `export function f(): number {
      const arr: number[] = [];
      let last = 0;
      for (let i = 0; i < 12; i++) last = arr.push(i);
      return last + arr.length + arr[11];
    }`,
      { f: [] },
    ],
    [
      "a store far past the length grows and zero-fills identically in both lanes",
      `export function f(): number {
      const arr: number[] = [];
      arr.push(1);
      arr[10] = 5;
      let t = 0;
      for (let i = 0; i < arr.length; i++) t = t + arr[i];
      return t + arr.length;
    }`,
      { f: [] },
    ],
    [
      "an out-of-bounds read of a NARROWED array still yields NaN, exactly as the f64 layout does",
      `export function f(n: number): number {
      const arr: number[] = [];
      for (let i = 0; i < 5; i++) arr.push(i);
      const v = arr[n];
      return v === v ? 1 : 0;
    }`,
      { f: [3] },
    ],
    [
      "an out-of-bounds read of a NARROWED array still yields NaN, exactly as the f64 layout does (2)",
      `export function f(n: number): number {
      const arr: number[] = [];
      for (let i = 0; i < 5; i++) arr.push(i);
      arr[0] = 0.5;
      const v = arr[n];
      return v === v ? 1 : 0;
    }`,
      { f: [3] },
    ],
  ]);
});
