// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { beforeAll, describe, expect, it } from "vitest";
import { compile, compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const source = `
let calls = 0;
export function count(a, b) { return arguments.length; }
export function shape(a, b) { return [arguments.length, 0 in arguments, 1 in arguments, 2 in arguments, a, b, arguments[2]]; }
export function rest(...args) { return args; }
export function both(first, ...remaining) { return [arguments.length, first, remaining]; }
export function defaults(a = ++calls, b = ++calls) { return [arguments.length, a, b, calls]; }
export function inside() { return count(1, undefined); }
export function visit(x) {
  let n = 0;
  x.forEach(() => n++);
  return [x.length, 1 in x, Object.keys(x), n];
}
export function identity(x) { return x; }
export function match(pattern, text) { return [pattern.test(text), pattern.lastIndex]; }
export function make(flags, index) {
  const pattern = new RegExp("a", flags);
  pattern.lastIndex = index;
  return pattern;
}
export function change(x, y) { x[0] = 42; return [y[0], y.byteOffset, x === y]; }
export function pair() {
  const whole = new Uint8Array([0, 5, 7, 9]);
  return [whole, whole.subarray(1, 3), new Uint16Array(whole.buffer, 2, 1)];
}
export function sparse() { return [1, , undefined, ,]; }
`;

async function load(target: "standalone" | "linear", program: string, fileName: string) {
  const result = await compile(program, { fileName, ir: true, target });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, result.importObject);
  return wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => unknown>;
}

describe.each(["standalone", "linear"] as const)("JavaScript value presence on %s", (target) => {
  let api: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    api = await load(target, source, "entry.js");
  }, 90_000);

  it("does not pad fixed arguments on JavaScript rest calls re-exported by TypeScript", async () => {
    const result = await compileMulti(
      {
        "index.ts": 'export { count } from "./impl.js";',
        "impl.js": "export function count(first, ...remaining) { return arguments.length; }",
      },
      "index.ts",
      { ir: true, target },
    );
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, result.importObject);
    const { count } = wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => unknown>;
    expect(count!()).toBe(0);
    expect(count!(undefined)).toBe(1);
    expect(count!(0, undefined)).toBe(2);
  }, 90_000);

  it("counts supplied arguments including trailing undefined and omits missing fixed arguments before rest", () => {
    expect(api.inside!()).toBe(2);
    expect(api.count!(1, undefined)).toBe(api.inside!());
    for (const args of [
      [],
      [undefined],
      [1],
      [1, undefined],
      [undefined, 2],
      [1, undefined, 3],
      [1, undefined, undefined],
    ]) {
      expect(api.shape!(...args)).toStrictEqual([
        args.length,
        0 in args,
        1 in args,
        2 in args,
        args[0],
        args[1],
        args[2],
      ]);
      expect(api.rest!(...args)).toStrictEqual(args);
      expect(api.both!(...args)).toStrictEqual([args.length, args[0], args.slice(1)]);
    }
  });

  it("runs each needed default once without changing arguments.length", () => {
    expect(api.defaults!()).toStrictEqual([0, 1, 2, 2]);
    expect(api.defaults!(undefined)).toStrictEqual([1, 3, 4, 4]);
    expect(api.defaults!(10, undefined)).toStrictEqual([2, 10, 5, 5]);
    expect(api.defaults!(undefined, 20, undefined)).toStrictEqual([3, 6, 20, 6]);
  });

  it("keeps typed defaults and optional parameters", async () => {
    const typed = await load(
      target,
      `
      export function greet(who: string, mark = "!") { return who + mark; }
      export function option(who: string, mark?: string) { return who + (mark === undefined ? "?" : mark); }
    `,
      "typed.ts",
    );
    for (const args of [["x"], ["x", undefined]]) {
      expect(typed.greet!(...args)).toBe("x!");
      expect(typed.option!(...args)).toBe("x?");
    }
    expect(typed.greet!("x", ".")).toBe("x.");
    expect(typed.option!("x", ".")).toBe("x.");
  }, 90_000);

  it("preserves absent and undefined indices on both sides, including trailing holes", () => {
    const values = new Array(4);
    values[0] = 1;
    values[2] = undefined;
    expect(api.visit!(values)).toStrictEqual([4, false, ["0", "2"], 2]);
    expect(api.visit!([1, undefined, 3])).toStrictEqual([3, true, ["0", "1", "2"], 3]);
    for (const output of [api.identity!(values), api.sparse!()]) {
      expect(output).toStrictEqual(values);
      expect(Object.keys(output as unknown[])).toEqual(["0", "2"]);
    }
    expect(api.identity!(new Array(3))).toStrictEqual(new Array(3));
  });

  it("registers the array before visiting its own indices and reads each getter once", () => {
    const input = new Array(7);
    const child = { label: "shared" };
    input[1] = input;
    input[3] = child;
    let reads = 0;
    Object.defineProperty(input, "5", {
      get() {
        reads++;
        return child;
      },
    });
    Object.setPrototypeOf(
      input,
      Object.create(Array.prototype, {
        2: {
          get() {
            throw new Error("inherited index");
          },
        },
      }),
    );
    const output = api.identity!(input) as unknown[];
    expect(reads).toBe(1);
    expect(output.length).toBe(7);
    expect(Object.keys(output)).toEqual(["1", "3", "5"]);
    expect(output[1]).toBe(output);
    expect(output[3]).toStrictEqual(child);
    expect(output[5]).toBe(output[3]);
  });

  it("preserves RegExp.lastIndex in both directions and keeps changes in the copy", () => {
    for (const flags of ["g", "y"]) {
      const pattern = new RegExp("a", flags);
      expect(api.match!(pattern, "a")).toEqual([true, 1]);
      expect(pattern.lastIndex).toBe(0);
      pattern.lastIndex = 1;
      expect(api.match!(pattern, "a")).toEqual([false, 0]);
      expect(api.match!(pattern, "ba")).toEqual([true, 2]);
      expect(pattern.lastIndex).toBe(1);
      expect((api.make!(flags, 3) as RegExp).lastIndex).toBe(3);
    }
  });

  it("copies each backing store once and retains view offsets without changing the source", () => {
    const bytes = new Uint8Array([0, 5, 7, 0xff]);
    const view = bytes.subarray(1, 3);
    expect(api.change!(view, view)).toEqual([42, 1, true]);
    expect(api.change!(view, bytes.subarray(1))).toEqual([42, 1, false]);
    expect(api.change!(view, bytes.slice(1))).toEqual([5, 0, false]);
    expect(bytes[1]).toBe(5);

    const [whole, part, words] = api.pair!() as [Uint8Array, Uint8Array, Uint16Array];
    expect(part.buffer).toBe(whole.buffer);
    expect(words.buffer).toBe(whole.buffer);
    expect(words).toBeInstanceOf(Uint16Array);
    expect([part.byteOffset, part.length, words.byteOffset, words.length]).toEqual([1, 2, 2, 1]);
    whole[1] = 99;
    expect(part[0]).toBe(99);
    const copied = api.identity!([view, view, new Uint16Array(bytes.buffer)]) as [Uint8Array, Uint8Array, Uint16Array];
    expect(copied[0]).toBe(copied[1]);
    expect(copied[2].buffer).toBe(copied[0].buffer);
    expect(copied[2].buffer).not.toBe(bytes.buffer);
    expect(new Uint8Array(copied[2].buffer)).toEqual(bytes);

    const odd = new Uint8Array([0xff, 5, 7]);
    const tail = api.identity!(odd.subarray(1)) as Uint8Array;
    expect(tail.byteOffset).toBe(1);
    expect(new Uint8Array(tail.buffer)).toEqual(odd);
  });

  it("defines __proto__ as an own data field", () => {
    const object = JSON.parse('{"regular":9,"__proto__":8}');
    const copy = api.identity!(object);
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(copy, "__proto__")).toEqual(
      Object.getOwnPropertyDescriptor(object, "__proto__"),
    );
    expect(copy).toEqual(object);
  });
});
