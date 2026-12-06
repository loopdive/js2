// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7873 — the native generator frame engine, driven synthetically: no source plan reaches it before #7886 adds the
// native `dynamic` frame carrier. Every kernel module has zero imports.
import { describe, expect, it } from "vitest";
import {
  controlShape,
  bumping,
  counterShape,
  nativeGeneratorFrameKernel,
  read,
  type GeneratorKernelOperations,
  type GeneratorShape,
} from "./helpers/native-generator-frame-kernel.js";

const NEXT = 0;
const RETURN = 1;
const THROW = 2;

interface Kernel {
  run(...args: unknown[]): unknown;
  step(generator: unknown, mode: number, sent?: unknown): [unknown, number];
  count(): number;
  observed(): number;
  isTypeError(value: unknown): number;
  messageLength(error: unknown): number;
  messageChar(error: unknown, index: number): number;
  undefined(): unknown;
  tag: WebAssembly.Tag;
}

async function instantiate(shape: GeneratorShape) {
  const compiled = await WebAssembly.compile(Uint8Array.from(nativeGeneratorFrameKernel(shape)));
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  return (await WebAssembly.instantiate(compiled, {})).exports as unknown as Kernel;
}
const counter = (body: Parameters<typeof counterShape>[0]) => instantiate(counterShape(body));
const counting = () => counter(bumping);

/** Identity, not structure: the kernel's undefined is an opaque struct. */
function expectStep([value, done]: [unknown, number], expected: unknown, expectedDone: number): void {
  expect(value).toBe(expected);
  expect(done).toBe(expectedDone);
}

/** The tag payload of the exception `action` throws. */
function thrown(k: Kernel, action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(WebAssembly.Exception);
    return (error as WebAssembly.Exception).getArg(k.tag, 0);
  }
  throw new Error("expected a throw");
}

describe("#7873 native generator frame engine", () => {
  it("is lazy: the factory runs no body state", async () => {
    const k = await counting();
    const g = k.run("x");
    expect(k.count()).toBe(0);
    expectStep(k.step(g, NEXT), "x", 0);
    expect(k.count()).toBe(1);
  });

  it("delivers next(v) to the resumed state", async () => {
    const k = await counting();
    const g = k.run("x");
    expectStep(k.step(g, NEXT, "ignored"), "x", 0);
    expectStep(k.step(g, NEXT, "a"), "a", 0);
    expectStep(k.step(g, NEXT, "b"), "b", 1);
    expectStep(k.step(g, NEXT), k.undefined(), 1);
    expect(k.count()).toBe(2);
  });

  it.each([
    ["at start", 0],
    ["mid-body", 1],
    ["after completion", 3],
  ])("return(v) %s completes with (v, done)", async (_, nexts) => {
    const k = await counting();
    const g = k.run("x");
    for (let i = 0; i < nexts; i++) k.step(g, NEXT, "s");
    const work = k.count();
    expectStep(k.step(g, RETURN, "r"), "r", 1);
    expectStep(k.step(g, NEXT), k.undefined(), 1);
    expect(k.count()).toBe(work);
  });

  it.each([
    ["at start", 0],
    ["mid-body", 1],
    ["after completion", 3],
  ])("throw(e) %s throws e and leaves the generator completed", async (_, nexts) => {
    const k = await counting();
    const g = k.run("x");
    for (let i = 0; i < nexts; i++) k.step(g, NEXT, "s");
    const work = k.count();
    const error = { reason: "e" };
    expect(thrown(k, () => k.step(g, THROW, error))).toBe(error);
    expectStep(k.step(g, NEXT), k.undefined(), 1);
    expect(k.count()).toBe(work);
  });

  // A running generator rejects next, return and throw alike (GeneratorValidate), before any mode is honoured.
  it.each([
    ["next", NEXT],
    ["return", RETURN],
    ["throw", THROW],
  ])("throws a TypeError on a re-entrant %s and completes the outer generator", async (_, mode) => {
    const k = await counter(
      (ops) => (e) => e.body.push({ op: "local.get", index: 0 }, { op: "i32.const", value: mode }, e.call(ops.reenter)),
    );
    const g = k.run("x");
    const error = thrown(k, () => k.step(g, NEXT));
    expect(k.isTypeError(error)).toBe(1);
    const message = Array.from({ length: k.messageLength(error) }, (_, i) => k.messageChar(error, i));
    expect(String.fromCharCode(...message)).toBe("Generator is already running");
    expectStep(k.step(g, NEXT), k.undefined(), 1);
  });

  it("refuses a plan whose resumed state cannot receive a throw", () => {
    const shape = counterShape(bumping);
    const states: typeof shape.states = (ops) =>
      shape.states(ops).map((state) => (state.id === 2 ? { ...state, resume: undefined } : state));
    expect(() => nativeGeneratorFrameKernel({ ...shape, states })).toThrow(
      "prepared generator frame resumes a state without a resume operation",
    );
  });

  it("throws a parameter-initialiser error from the factory", async () => {
    const k = await instantiate({
      values: [{ id: 0, type: { kind: "externref" }, param: 0 }],
      states: (ops) => [
        {
          id: 0,
          restore: [],
          body: (e) => e.body.push({ op: "local.get", index: e.local(0) }, e.call(ops.boom)),
          terminator: { kind: "suspend", next: 1, live: [] },
        },
        { id: 1, restore: [], resume() {}, body() {}, terminator: { kind: "resolve", value: read(0) } },
      ],
    });
    const error = { reason: "param" };
    expect(thrown(k, () => k.run(error))).toBe(error);
  });

  it("follows goto/branch in the local state cell; frame field 0 stays EXECUTING until the suspend", async () => {
    const k = await instantiate(controlShape);
    const taken = k.run(1);
    expectStep(k.step(taken, NEXT, "s"), "s", 0);
    expect(k.observed()).toBe(-1);
    expectStep(k.step(taken, NEXT, "t"), "s", 1);
    const other = k.run(0);
    expectStep(k.step(other, NEXT, "s"), k.undefined(), 0);
    expectStep(k.step(other, NEXT, "t"), "s", 1);
  });
});
