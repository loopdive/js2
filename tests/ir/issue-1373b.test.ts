// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #1373b — an async function whose operand is settled answers a promise, and starts before its caller goes on.
import { expect, it } from "vitest";
import { js2Exports } from "../helpers/both-answers.js";

it("an async function awaits another one", async () => {
  const { twice } = await js2Exports(`
    async function base(): Promise<number> {
      return await Promise.resolve(20) + 1;
    }
    export async function twice(): Promise<number> {
      const x: number = await base();
      return x * 2;
    }
  `);
  const answer = twice!();
  expect(answer).toBeInstanceOf(Promise);
  await expect(answer).resolves.toBe(42);
});

it("a caller that does not wait gets no number", async () => {
  const { main } = await js2Exports(`
    async function f(): Promise<number> {
      return await Promise.resolve(41) + 1;
    }
    export function main(): string {
      return typeof (f() as unknown as number);
    }
  `);
  expect(main!()).toBe("object");
});
