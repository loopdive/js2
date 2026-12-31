// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { splitValueBridge } from "../src/runtime/value-bridge.js";
import { VALUE_KIND as K } from "../src/shared/contracts/value-bridge-abi.js";

// (#10337) A thenable can expose a resolve function as its own `then`.
describe.each(["standalone", "linear"] as const)("async exports on %s", (target) => {
  async function load(source: string, fileName: string) {
    const result = await compile(source, { fileName, target });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, result.importObject);
    return wrapCompiledExports(result, instance);
  }

  it("returns an argument from a JavaScript async function", async () => {
    const api = await load("export async function echo(value) { return value; }", "echo.js");
    await expect(api.echo("hello")).resolves.toBe("hello");
    await expect(api.echo(0)).resolves.toBe(0);
    await expect(api.echo({ n: 1 })).resolves.toEqual({ n: 1 });
  });

  it("returns a typed argument and still follows promises, thenables and rejections", async () => {
    const api = await load(
      `
      export async function echo(value: string): Promise<string> { return value; }
      export async function ready() { return Promise.resolve(7); }
      export async function later() { return { then(resolve: (x: number) => void) { resolve(8); } }; }
      export async function fail() { return Promise.reject(9); }
    `,
      "typed.ts",
    );
    await expect(api.echo("world")).resolves.toBe("world");
    await expect(api.ready()).resolves.toBe(7);
    await expect(api.later()).resolves.toBe(8);
    await expect(api.fail()).rejects.toBe(9);
  });
});

describe.each(["standalone", "linear"] as const)("batched promise reads on %s", (target) => {
  it("observes each open watch once and releases the settled tail", async () => {
    const result = await compile(
      `
      export function wait() { return new Promise(function() {}); }
      export function ready() { return Promise.resolve(7); }
      export function fail() { return Promise.reject(8); }
    `,
      { ir: true, target, fileName: "watches.js" },
    );
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, buildCompiledImports(result));
    const real = instance.exports as Record<string, Function>;
    let reads = 0;
    let kept = 0;
    const { wrapped } = splitValueBridge(
      {
        ...real,
        __js2b_watch_done(state: number) {
          reads++;
          return real.__js2b_watch_done!(state);
        },
        __js2b_release(from: number) {
          kept = from;
          real.__js2b_release!(from);
        },
      },
      true,
    );
    for (let i = 0; i < 64; i++) expect(wrapped.wait()).toBeInstanceOf(Promise);
    const open = kept;
    expect(open).toBeGreaterThan(0);
    const ready = wrapped.ready();
    const failed = wrapped.fail().catch((reason: unknown) => reason);
    expect(await Promise.all([ready, failed])).toEqual([7, 8]);
    expect(reads).toBe(66);
    expect(kept).toBe(open);
    expect(await wrapped.ready()).toBe(7);
    expect(reads).toBe(131);
    expect(kept).toBe(open);
  });
});

// Exercise native jobs independently of the IR runtime's synchronous run_jobs.
function driver() {
  const values = new Map<number, number>();
  const jobs: string[] = [];
  let drain: (() => void) | undefined;
  let next = 0;
  let released = 0;
  const bridge = splitValueBridge(
    {
      __js2b_call_any_start: () => ++next,
      __js2b_watch: (id: number) => id,
      __js2b_watch_done: (id: number) => {
        jobs.push("read" + id);
        return Number(values.has(id));
      },
      __js2b_watch_value: (id: number) => values.get(id),
      __js2b_take_threw: () => 0,
      __js2b_kind: (id: number) => (id < 100 ? K.promise : K.number),
      __js2b_number: (id: number) => id,
      __js2b_release: (from: number) => {
        released = from;
      },
      __js2b_run_jobs: () => jobs.push("jobs"),
      __microtasks_pending: () => Number(!!drain),
      __drain_microtasks: () => {
        jobs.push("drain");
        const action = drain;
        drain = undefined;
        action?.();
      },
    },
    true,
  );
  return {
    ...bridge,
    values,
    jobs,
    schedule(fn: () => void) {
      drain = fn;
    },
    kept: () => released,
  };
}

it("polls again after a later native job and preserves each guest checkpoint", async () => {
  const d = driver();
  const first = d.wrapped.start();
  d.values.set(1, 101);
  d.schedule(() => d.values.set(2, 102));
  const second = d.wrapped.start();
  expect(d.jobs).toEqual(["jobs", "jobs"]);
  await Promise.resolve();
  expect(d.jobs).toEqual(["jobs", "jobs", "read1", "read2", "drain", "read2"]);
  expect(d.kept()).toBe(0);
  expect(await Promise.all([first, second])).toEqual([101, 102]);
});

it("checks new nested watches without spinning on unchanged ones", async () => {
  const d = driver();
  d.values.set(1, 9);
  d.values.set(9, 109);
  const nested = d.wrapped.start();
  const open = d.wrapped.start();
  await Promise.resolve();
  expect(d.kept()).toBe(10);
  expect(await nested).toBe(109);
  expect(d.kept()).toBe(3);
  expect(d.jobs).toEqual(["jobs", "jobs", "read1", "read2", "jobs", "read9", "read2"]);
  d.values.set(2, 102);
  d.afterCall();
  expect(await open).toBe(102);
  expect(d.kept()).toBe(0);
});

it("reads open watches once when only the first native job actually drains", async () => {
  const d = driver();
  d.schedule(() => {});
  for (let i = 0; i < 64; i++) d.wrapped.start();
  await Promise.resolve();
  expect(d.jobs.filter((job) => job === "jobs")).toHaveLength(64);
  expect(d.jobs.filter((job) => job === "drain")).toHaveLength(1);
  expect(d.jobs.filter((job) => job.startsWith("read"))).toHaveLength(64);
});
