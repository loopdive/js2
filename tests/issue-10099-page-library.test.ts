// #10099 — a program that uses only page functions for plain values, such as `prompt`, holds no code for page objects.
import { setImmediate } from "node:timers/promises";
import { expect, it } from "vitest";

import { compile } from "../src/index.js";

const sizeOf = async (source: string): Promise<number> => {
  const { success, binary } = await compile(source, { target: "standalone", platform: "web", emitWat: false });
  expect(success).toBe(true);
  return binary.length;
};

it("keeps the objects of a page out of a program that only asks for a text", async () => {
  const asks =
    'export const isError = (value: unknown): boolean => value instanceof Error; export const main = () => prompt("Name?");';
  const small = await sizeOf(asks);
  await setImmediate();
  // An alias of the global object reaches every object of the page.
  const alias = await sizeOf(`${asks} const all: any = globalThis; export const title = () => all.document.title;`);
  expect(small).toBeLessThan(alias * 0.7);
});
