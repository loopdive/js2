// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10739 — what the passes over a whole program write down about its code keeps the code before each pass alive.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { beforeEach, expect, it } from "vitest";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { contains, forgetCode, forgetMuchCode, seek } from "../src/wasm/physical/code-columns.js";

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

const CONSTANTS = seek(["i32.const"]);
const n: NeutralInstr = { op: "i32.const", value: 1 };
/** Asks for code that nobody else holds. */
const written = (rows: number): WeakRef<object> => {
  const body = new Array<NeutralInstr>(rows).fill(n);
  expect(contains(body, CONSTANTS)).toBe(true);
  return new WeakRef(body);
};
/** A weak reference holds its object until the current job ends. */
const isAlive = async (code: WeakRef<object>): Promise<boolean> => {
  await new Promise((resolve) => setTimeout(resolve));
  collect();
  return code.deref() !== undefined;
};

beforeEach(forgetCode);

it("gives up the code of a large program between two passes", async () => {
  const code = written(1_000_000);
  expect(await isAlive(code)).toBe(true);
  forgetMuchCode();
  expect(await isAlive(code)).toBe(false);
});

it("keeps what it knows of a small program for the next pass", async () => {
  const code = written(1_000);
  forgetMuchCode();
  expect(await isAlive(code)).toBe(true);
});
