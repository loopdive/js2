// #10099 — a program that uses only page functions for plain values, such as `prompt`, holds no code for page objects.
import { expect, it } from "vitest";

import { compile } from "../src/index.js";

const sizeOf = async (source: string): Promise<number> => {
  const { success, binary } = await compile(source, { target: "standalone", platform: "web", emitWat: false });
  expect(success).toBe(true);
  return binary.length;
};

it("keeps the objects of a page out of a program that only asks for a text", async () => {
  const uses = "export const isError = (value: unknown): boolean => value instanceof Error;";
  const asks = await sizeOf(`${uses} export const main = () => prompt("Name?");`);
  const reads = await sizeOf(`${uses} export const main = () => document.title;`);
  expect(asks).toBeLessThan(reads * 0.7);
});
