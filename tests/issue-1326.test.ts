// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1326 — Promise.resolve, Promise.reject, then and catch on the native microtask queue.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { js2Exports } from "./helpers/both-answers.js";

describe("#1326 — promises compile", () => {
  it("Promise.resolve(value) compiles successfully", async () => {
    const r = await compile(`
      export async function test(): Promise<number> {
        return await Promise.resolve(42);
      }
    `);
    expect(r.success, JSON.stringify(r.errors)).toBe(true);
  });

  it("Promise.resolve(...).then(fn) compiles successfully", async () => {
    const r = await compile(`
      export function test(): number {
        let v = 0;
        Promise.resolve(7).then((x: number) => { v = x; });
        return v;
      }
    `);
    expect(r.success, JSON.stringify(r.errors)).toBe(true);
  });
});

describe("#1326 — microtask queue and Promise.then", () => {
  /** What `schedule` answers, and what its callbacks have stored once it has returned. */
  async function scheduleThenValue(source: string): Promise<unknown[]> {
    const { schedule, value } = await js2Exports(source);
    return [schedule!(), value!()];
  }

  it("runs a fulfilled .then callback only after the export has returned", async () => {
    const answers = await scheduleThenValue(`
      let out = 0;
      export function schedule(): number {
        Promise.resolve(7).then((x: number) => {
          out = x + 1;
          return out;
        });
        return out;
      }
      export function value(): number { return out; }
    `);

    expect(answers).toEqual([0, 8]);
  });

  it("drains chained .then callbacks in microtask order", async () => {
    const answers = await scheduleThenValue(`
      let out = 0;
      export function schedule(): number {
        Promise.resolve(1)
          .then((x: number) => x + 1)
          .then((x: number) => {
            out = x * 2;
            return out;
          });
        return out;
      }
      export function value(): number { return out; }
    `);

    expect(answers).toEqual([0, 4]);
  });

  it("routes rejected promises through the onRejected continuation", async () => {
    const answers = await scheduleThenValue(`
      let out = 0;
      export function schedule(): number {
        Promise.reject(5).then(undefined, (reason: number) => {
          out = reason + 2;
          return out;
        });
        return out;
      }
      export function value(): number { return out; }
    `);

    expect(answers).toEqual([0, 7]);
  });

  it("routes a rejected promise through .catch", async () => {
    const answers = await scheduleThenValue(`
      let out = 0;
      export function schedule(): number {
        Promise.reject(5).catch((reason: number) => {
          out = reason + 3;
          return out;
        });
        return out;
      }
      export function value(): number { return out; }
    `);

    expect(answers).toEqual([0, 8]);
  });

  it("a fulfilled promise skips its .catch handler", async () => {
    const answers = await scheduleThenValue(`
      let out = 0;
      export function schedule(): number {
        Promise.resolve(10).catch((_reason: number) => {
          out = 999;
          return out;
        }).then((v: number) => {
          out = v;
          return out;
        });
        return out;
      }
      export function value(): number { return out; }
    `);

    expect(answers).toEqual([0, 10]);
  });
});
