// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A promise takes properties of its own, as Deno's `refOpPromise` needs: it keeps an id under a symbol.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

describe("own properties of a promise", () => {
  it("has a value under a symbol and under a name", async () => {
    const exports = await js2Exports(`
      const promiseIdSymbol: any = Symbol.for("Deno.core.internalPromiseId");
      export function test(): number {
        const wrappedPromise: any = Promise.resolve(1);
        wrappedPromise[promiseIdSymbol] = 0;
        wrappedPromise.named = 43;
        return (wrappedPromise[promiseIdSymbol] === 0 ? 1 : 0) +
          (wrappedPromise.named === 43 ? 2 : 0);
      }
    `);
    expect(exports.test!()).toBe(3);
  });

  it("two promises have properties of their own", async () => {
    const exports = await js2Exports(`
      const key: any = Symbol.for("promise.identity");
      export function test(): number {
        const first: any = Promise.resolve(1);
        const alias: any = first;
        const second: any = Promise.resolve(2);
        first[key] = 11;
        first.named = 12;
        second[key] = 21;
        second.named = 22;
        return alias[key] === 11 && alias.named === 12 &&
          second[key] === 21 && second.named === 22 ? 1 : 0;
      }
    `);
    expect(exports.test!()).toBe(1);
  });

  it("still has the methods of `Promise.prototype`", async () => {
    const exports = await js2Exports(`
      const retainedPromisePrototype: any = Promise.prototype;
      export function test(): number {
        const promise: any = Promise.resolve(1);
        promise.named = 42;
        return retainedPromisePrototype !== undefined &&
          typeof promise.then === "function" &&
          typeof promise.catch === "function" &&
          typeof promise.finally === "function" ? 1 : 0;
      }
    `);
    expect(exports.test!()).toBe(1);
  });

  it("`then`, `catch` and `finally` in variables", async () => {
    const exports = await js2Exports(`
      const retainedPromisePrototype: any = Promise.prototype;
      let score = 0;
      export function test(): number {
        const fulfilled: any = Promise.resolve(4);
        const rejected: any = Promise.reject(8);
        const thenMethod: any = fulfilled.then;
        const catchMethod: any = rejected.catch;
        const finallyMethod: any = fulfilled.finally;
        thenMethod.call(fulfilled, (value: number) => { score += value; });
        catchMethod.call(rejected, (reason: number) => { score += reason; });
        finallyMethod.call(fulfilled, () => { score += 100; });
        return retainedPromisePrototype !== undefined ? 1 : -1;
      }
      export function read(): number { return score; }
    `);
    expect(exports.test!()).toBe(1);
    await Promise.resolve();
    expect(exports.read!()).toBe(112);
  });

  it("shows them to `Reflect`", async () => {
    const exports = await js2Exports(`
      const key: any = Symbol.for("promise.reflection");
      export function test(): number {
        const promise: any = Promise.resolve(1);
        promise[key] = 31;
        promise.named = 32;
        const named: any = Reflect.getOwnPropertyDescriptor(promise, "named");
        const symbolic: any = Reflect.getOwnPropertyDescriptor(promise, key);
        const ownNames: any = Reflect.ownKeys(promise);
        let sawNamed = false;
        for (let i = 0; i < ownNames.length; i++) {
          if (ownNames[i] === "named") sawNamed = true;
        }
        return Object.prototype.hasOwnProperty.call(promise, key) &&
          Object.prototype.hasOwnProperty.call(promise, "named") &&
          Reflect.has(promise, key) && Reflect.get(promise, key) === 31 &&
          named !== undefined && named.value === 32 &&
          symbolic !== undefined && symbolic.value === 31 && sawNamed ? 1 : 0;
      }
    `);
    expect(exports.test!()).toBe(1);
  });
});
