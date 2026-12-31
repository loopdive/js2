import { describe, it, expect } from "vitest";
import { compiledExports } from "./helpers/answers-as-node.js";

// #2122 — String.fromCharCode / fromCodePoint silently dropped every argument
// after the first. The per-argument results are joined, and each argument is
// evaluated exactly once, in order.

async function run(source: string): Promise<unknown> {
  const { test } = await compiledExports(source);
  return test!();
}

describe("#2122 fromCharCode/fromCodePoint keep all arguments", () => {
  it("fromCharCode(104,105,33) === 'hi!'", async () => {
    expect(await run(`export function test(): string { return String.fromCharCode(104, 105, 33); }`)).toBe("hi!");
  });

  it("fromCodePoint(97, 0x1F600) === 'a😀'", async () => {
    expect(await run(`export function test(): string { return String.fromCodePoint(97, 0x1F600); }`)).toBe("a😀");
  });

  it("fromCharCode evaluates each argument exactly once, in order", async () => {
    expect(
      await run(
        `let n = 0; function c(x: number): number { n++; return x; }
         export function test(): number { String.fromCharCode(c(72), c(105), c(33)); return n; }`,
      ),
    ).toBe(3);
  });

  it("fromCharCode multi-arg length / content", async () => {
    expect(await run(`export function test(): number { return String.fromCharCode(104, 105, 33).length; }`)).toBe(3);
    expect(
      await run(`export function test(): number { return String.fromCharCode(104, 105, 33).charCodeAt(2); }`),
    ).toBe(33);
  });

  it("fromCodePoint multi-arg concatenates with surrogate pairs", async () => {
    // "a😀" — 'a' (1) + U+1F600 surrogate pair (2) = length 3
    expect(await run(`export function test(): number { return String.fromCodePoint(97, 0x1F600).length; }`)).toBe(3);
    expect(
      await run(`export function test(): number { return String.fromCodePoint(97, 0x1F600).charCodeAt(0); }`),
    ).toBe(97);
    expect(
      await run(`export function test(): number { return String.fromCodePoint(97, 0x1F600).charCodeAt(1); }`),
    ).toBe(0xd83d);
  });
});
