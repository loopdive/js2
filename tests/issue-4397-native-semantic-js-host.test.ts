// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledAdapterImports, buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

function wasmImports(binary: Uint8Array): WebAssembly.ModuleImportDescriptor[] {
  return WebAssembly.Module.imports(new WebAssembly.Module(binary));
}

async function instantiate(source: string, semanticProviders?: "native-first") {
  const result = await compile(source, {
    fileName: `issue-4397-${semanticProviders ?? "default"}.ts`,
    semanticProviders,
  });
  expect(result.success, result.errors.map((error) => error.message).join("; ")).toBe(true);
  const imports = buildCompiledImports(result);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  imports.setInstance?.(instance);
  return { result, imports, instance, exports: wrapCompiledExports(result, instance) };
}

describe("#4397 native semantics in a JavaScript environment", () => {
  it("builds native-first imports without installing compatibility semantics into ambient intrinsics", async () => {
    const native = await compile(`export function value(): number { return 1; }`, {
      fileName: "issue-4397-no-ambient-compat.ts",
      semanticProviders: "native-first",
    });
    expect(native.success, native.errors.map((error) => error.message).join("; ")).toBe(true);

    let definitions = 0;
    const observedRegExp = new Proxy(function BoundaryRegExp() {}, {
      defineProperty(target, key, descriptor) {
        definitions += 1;
        return Reflect.defineProperty(target, key, descriptor);
      },
    });
    buildCompiledImports(native, { RegExp: observedRegExp });
    expect(definitions).toBe(0);
    expect(native.adapterManifest).toMatchObject({
      schemaVersion: 1,
      targetProfile: { semanticProviders: "native-first" },
    });
    expect(Object.isFrozen(native.adapterManifest)).toBe(true);
    expect(Object.isFrozen(native.adapterManifest?.imports)).toBe(true);
    expect(native.importsHelper).toContain("buildCompiledAdapterImports");
    expect(native.importsHelper).toContain('"semanticProviders": "native-first"');
    buildCompiledAdapterImports(native.adapterManifest!, { RegExp: observedRegExp });
    expect(definitions).toBe(0);
    // (#6979) The host-assisted compatibility profile that did install ambient
    // semantics is gone; the default build installs none either.
    const implicit = await compile(`export function value(): number { return 1; }`, {
      fileName: "issue-4397-ambient-default.ts",
    });
    buildCompiledImports(implicit, { RegExp: observedRegExp });
    expect(definitions).toBe(0);
  });

  it("runs object-rest CopyDataProperties natively while retaining JS-owned boundary objects", async () => {
    const native = await instantiate(
      `
        export function localRest(): number {
          const { a, ...rest }: any = { a: 1, b: 2, c: 3 };
          return rest.b * 10 + rest.c;
        }
        export function loopRest(): number {
          let result = 0;
          for (const { a, ...rest } of [{ a: 1, b: 5 }]) result = a * 10 + rest.b;
          return result;
        }
        export function boundaryRest(source: any): any {
          const { skip, ...rest } = source;
          return rest;
        }
      `,
      "native-first",
    );

    expect(native.exports.localRest()).toBe(23);
    expect(native.exports.loopRest()).toBe(15);

    let getterCalls = 0;
    const source = Object.defineProperties(
      { skip: 1, kept: 2 },
      {
        doubled: {
          enumerable: true,
          get() {
            getterCalls += 1;
            return 6;
          },
        },
        hidden: { enumerable: false, value: 9 },
      },
    );
    const rest = native.exports.boundaryRest(source);
    expect(source.skip).toBe(1);
    expect(getterCalls).toBe(1);
    expect(Object.keys(rest)).toEqual(["kept", "doubled"]);
    expect(rest.kept).toBe(2);
    expect(rest.doubled).toBe(6);
    expect("skip" in rest).toBe(false);
    expect("hidden" in rest).toBe(false);

    expect(wasmImports(native.result.binary).some((entry) => entry.name === "__extern_rest_object")).toBe(false);
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("runs object-rest assignment patterns without trapping", async () => {
    const native = await instantiate(
      `
        export function assignmentRest(): number {
          let a = 0;
          let rest: any = {};
          ({ a, ...rest } = { a: 1, b: 4 });
          return a * 10 + rest.b;
        }
      `,
      "native-first",
    );

    expect(native.exports.assignmentRest()).toBe(14);
  });

  // (#6979 / #7247) Fails on main before and after S7: a caller-owned host
  // DataView passed into an `any` parameter is not recognised by the native
  // regime's member call (`getUint8 is not a function`). it.fails flips this
  // row red the moment the caller-owned-view admission is fixed.
  it.fails("keeps DataView window and byte semantics in Wasm while admitting caller-owned views", async () => {
    const native = await instantiate(
      `
        export function windowed(): number {
          const buffer = new ArrayBuffer(12);
          const left = new DataView(buffer, 2, 8);
          const right = new DataView(buffer, 4, 4);
          left.setUint32(2, 0x01020304);
          return right.getUint32(0);
        }
        export function attributes(): number {
          const view = new DataView(new ArrayBuffer(10), 3, 4);
          return view.byteOffset * 100 + view.byteLength;
        }
        export function readBoundary(view: any): any { return view.getUint8(0); }
      `,
      "native-first",
    );

    expect(native.exports.windowed()).toBe(0x01020304);
    expect(native.exports.attributes()).toBe(304);
    const bytes = new Uint8Array([9, 8]);
    expect(native.exports.readBoundary(new DataView(bytes.buffer))).toBe(9);

    expect(wasmImports(native.result.binary).some((entry) => entry.name === "__dv_register_view")).toBe(false);
    expect(native.result.hostImportInventory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "__boundary_object_call", classification: "value-adapter" }),
      ]),
    );
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("keeps compiled bind state in Wasm", async () => {
    const local = await instantiate(
      `
        function add(left: number, right: number): number { return left + right; }
        const receiver: any = { base: 3 };
        function seesReceiver(): number { return this === receiver ? 3 : 0; }
        export function localArgs(): number {
          const bound = add.bind(undefined, 4);
          return bound(5);
        }
        export function localThis(): number {
          const bound = seesReceiver.bind(receiver);
          return bound();
        }
        export function nestedBound(): number {
          const first = add.bind(undefined, 1);
          const second = first.bind(undefined, 2);
          return second() * 10 + 3;
        }
      `,
      "native-first",
    );

    expect(local.exports.localArgs()).toBe(9);
    expect(local.exports.localThis()).toBe(3);
    expect(local.exports.nestedBound()).toBe(33);
    const localImports = wasmImports(local.result.binary).map((entry) => entry.name);
    expect(localImports).not.toContain("__boundary_callback_call_0");
    expect(localImports).not.toContain("__boundary_callback_call_1");
  });

  it("matches host-assisted string values and observable errors", async () => {
    const source = `
      export function value(): string {
        return "  alpha-beta  ".trim().toUpperCase().slice(0, 5);
      }
      export function echo(value: string): string {
        return value.trim().toUpperCase();
      }
      export function invalidRepeat(): string {
        return "x".repeat(-1);
      }
    `;
    const host = await instantiate(source);
    const native = await instantiate(source, "native-first");

    expect(native.exports.value()).toBe(host.exports.value());
    expect(native.exports.echo("  beta  ")).toBe(host.exports.echo("  beta  "));
    expect(() => host.exports.invalidRepeat()).toThrow();
    expect(() => native.exports.invalidRepeat()).toThrow();
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("runs the native JSON provider in a JS environment", async () => {
    const source = `
      export function normalize(text: string): string {
        const value: any = JSON.parse(text);
        value.extra = 3;
        return JSON.stringify(value);
      }
      export function invalid(text: string): number {
        JSON.parse(text);
        return 0;
      }
    `;
    const host = await instantiate(source);
    const native = await instantiate(source, "native-first");

    expect(native.exports.normalize('{"a":1}')).toBe(host.exports.normalize('{"a":1}'));
    expect(() => host.exports.invalid("{")).toThrow();
    expect(() => native.exports.invalid("{")).toThrow();
    expect(wasmImports(native.result.binary).filter((entry) => /^JSON_(parse|stringify)$/.test(entry.name))).toEqual(
      [],
    );
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("translates Wasm-owned errors only at the JS boundary", async () => {
    const source = `
      export function make(): TypeError { return new TypeError("bad"); }
      export function fail(): never { throw new TypeError("bad"); }
    `;
    const native = await instantiate(source, "native-first");

    const made = native.exports.make();
    expect(made).toBeInstanceOf(TypeError);
    expect(made.name).toBe("TypeError");
    expect(made.message).toBe("bad");

    let thrown: unknown;
    try {
      native.exports.fail();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TypeError);
    expect((thrown as Error).message).toBe("bad");
    expect(wasmImports(native.result.binary).some((entry) => entry.name === "__new_TypeError")).toBe(false);
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("runs the native RegExp provider in a JS environment", async () => {
    const source = `
      export function matches(value: string): boolean { return /^a+b$/i.test(value); }
      export function invalid(): number { new RegExp("["); return 0; }
    `;
    const host = await instantiate(source);
    const native = await instantiate(source, "native-first");

    expect(native.exports.matches("AAAb")).toBe(host.exports.matches("AAAb"));
    expect(native.exports.matches("ac")).toBe(host.exports.matches("ac"));
    expect(() => host.exports.invalid()).toThrow(SyntaxError);
    expect(() => native.exports.invalid()).toThrow(SyntaxError);
    expect(
      wasmImports(native.result.binary).filter(
        (entry) => entry.name === "RegExp_new" || entry.name.startsWith("RegExp_"),
      ),
    ).toEqual([]);
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("runs collection, Date, Number, and BigInt providers without semantic host imports", async () => {
    const source = `
      export function mapValue(): number {
        const value = new Map<string, number>();
        value.set("x", 1);
        return value.get("x")!;
      }
      export function setValue(): boolean {
        const value = new Set<number>();
        value.add(1);
        return value.has(1);
      }
      export function weakMapValue(): number {
        const key = {};
        const value = new WeakMap<object, number>();
        value.set(key, 2);
        return value.get(key)!;
      }
      export function dateValue(): number { return new Date(0).getUTCFullYear(); }
      export function numberValue(): string { return (12.5).toFixed(1); }
      export function bigintValue(): bigint { return BigInt("42") + 1n; }
    `;
    const host = await instantiate(source);
    const native = await instantiate(source, "native-first");

    expect(native.exports.mapValue()).toBe(host.exports.mapValue());
    expect(native.exports.setValue()).toBe(host.exports.setValue());
    expect(native.exports.weakMapValue()).toBe(host.exports.weakMapValue());
    expect(native.exports.dateValue()).toBe(host.exports.dateValue());
    expect(native.exports.numberValue()).toBe(host.exports.numberValue());
    expect(native.exports.bigintValue()).toBe(host.exports.bigintValue());
    expect(
      wasmImports(native.result.binary).filter((entry) => /^(Map|Set|WeakMap|Date|number|bigint)_/.test(entry.name)),
    ).toEqual([]);
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("keeps native-first BigInts on the signed-i64 carrier across storage and operators", async () => {
    const native = await instantiate(
      `
        interface Box { value: bigint }
        const box: Box = { value: 40n };
        const values: bigint[] = [40n];

        export function local(value: bigint): bigint {
          let copy = value;
          copy += 1n;
          return ++copy;
        }
        export function member(): bigint { box.value += 1n; return box.value; }
        export function element(): bigint { values[0]++; return values[0]; }
        export function unary(): bigint { return ~(-42n); }
        export function conversions(value: bigint): string {
          return Boolean(value) ? String(Number(value)) : "zero";
        }
        export function branches(flag: boolean): bigint {
          const maybe: bigint | null = flag ? 41n : null;
          return (maybe ?? 0n) || 1n;
        }
        export function compares(value: bigint): number {
          return value > 40n && value == 41n ? 1 : 0;
        }
      `,
      "native-first",
    );

    expect(native.exports.local(40n)).toBe(42n);
    expect(native.exports.member()).toBe(41n);
    expect(native.exports.element()).toBe(41n);
    expect(native.exports.unary()).toBe(41n);
    expect(native.exports.conversions(42n)).toBe("42");
    expect(native.exports.branches(true)).toBe(41n);
    expect(native.exports.branches(false)).toBe(1n);
    expect(native.exports.compares(41n)).toBe(1);

    const importNames = wasmImports(native.result.binary).map((entry) => entry.name);
    expect(importNames).not.toEqual(
      expect.arrayContaining([
        "__bigint_ctor_ref",
        "__host_bigint_binop",
        "__host_eq",
        "__host_loose_eq",
        "__to_boolean",
      ]),
    );
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("formats the full signed-i64 BigInt range natively for radices 2 through 36", async () => {
    const native = await instantiate(
      `
        export function hex(): string { return 255n.toString(16); }
        export function binary(): string { return (-10n).toString(2); }
        export function minimum(): string { return (-9223372036854775807n - 1n).toString(); }
        export function maximum(): string { return 9223372036854775807n.toString(); }
        export function zero(): string { return 0n.toString(36); }
      `,
      "native-first",
    );

    expect(native.exports.hex()).toBe("ff");
    expect(native.exports.binary()).toBe("-1010");
    expect(native.exports.minimum()).toBe("-9223372036854775808");
    expect(native.exports.maximum()).toBe("9223372036854775807");
    expect(native.exports.zero()).toBe("0");
    expect(wasmImports(native.result.binary).map(({ name }) => name)).not.toEqual(
      expect.arrayContaining(["bigint_toString", "bigint_toString_radix"]),
    );
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("selects native String.raw and extern-array join providers in a JavaScript environment", async () => {
    const native = await instantiate(
      `
        export function joined(): string {
          return "aba".split(/b/).join("-");
        }
        export function raw(): string {
          return String.raw({ raw: ["x", "y"] }, 1);
        }
      `,
      "native-first",
    );

    expect(native.exports.joined()).toBe("a-a");
    expect(native.exports.raw()).toBe("x1y");
    expect(wasmImports(native.result.binary).map(({ name }) => name)).not.toEqual(
      expect.arrayContaining(["__array_join_any", "__get_builtin"]),
    );
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("keeps Proxy.revocable and its revoker in Wasm", async () => {
    const native = await instantiate(
      `
        export function run(): number {
          const target: any = { value: 1 };
          const pair: any = Proxy.revocable(target, {
            get(inner: any, key: string): any { return inner[key]; },
          });
          pair.proxy.value;
          pair.revoke();
          let revoked = false;
          try { pair.proxy.value; } catch (error) { revoked = error instanceof TypeError; }
          pair.revoke();
          return revoked ? 42 : 0;
        }
        export function inspect(): any {
          const pair: any = Proxy.revocable({ value: 1 }, {});
          return pair.proxy.value;
        }
      `,
      "native-first",
    );

    expect(native.exports.inspect()).toBe(1);
    expect(native.exports.run()).toBe(42);
    expect(wasmImports(native.result.binary).map(({ name }) => name)).not.toContain("__proxy_revocable");
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("constructs ordinary native-first Proxy objects without a semantic host provider", async () => {
    const native = await instantiate(
      `
        export function run(): number {
          let gets = 0;
          const proxy: any = new Proxy({ value: 2 }, {
            get(target: any, key: any, receiver: any): any {
              gets += 1;
              return Reflect.get(target, key, receiver);
            },
          });
          return proxy.value + gets;
        }
      `,
      "native-first",
    );

    expect(native.exports.run()).toBe(3);
  });

  it("runs native Proxy [[Call]] and [[Construct]] traps and enforces construct results", async () => {
    const native = await instantiate(
      `
        function add(value: number): number { return value + 1; }
        function Box(value: number): void { (this as any).value = value; }

        export function callTrap(): number {
          const callable: any = new Proxy(add, {
            apply(target: any, receiver: any, args: any): any { return args[0] + 4; },
          });
          return callable(3);
        }

        export function constructTrap(): number {
          const Constructor: any = new Proxy(Box, {
            construct(target: any, args: any, newTarget: any): any {
              return { value: args[0] + 5 };
            },
          });
          return new Constructor(6).value;
        }

        export function constructForward(): number {
          const Constructor: any = new Proxy(Box, {});
          return new Constructor(7).value;
        }

        export function primitiveConstructResultThrows(): number {
          const Constructor: any = new Proxy(Box, {
            construct(): any { return 1; },
          });
          try { new Constructor(); }
          catch (error) { return error instanceof TypeError ? 1 : -1; }
          return 0;
        }

        export function nonConstructorTargetThrows(): number {
          const Constructor: any = new Proxy(() => 1, {});
          try { new Constructor(); }
          catch (error) { return error instanceof TypeError ? 1 : -1; }
          return 0;
        }
      `,
      "native-first",
    );

    expect(native.exports.callTrap()).toBe(7);
    expect(native.exports.constructTrap()).toBe(11);
    expect(native.exports.constructForward()).toBe(7);
    expect(native.exports.primitiveConstructResultThrows()).toBe(1);
    expect(native.exports.nonConstructorTargetThrows()).toBe(1);
    const imports = wasmImports(native.result.binary).map(({ name }) => name);
    expect(imports).not.toContain("__proxy_create");
    expect(imports).not.toContain("__construct_closure");
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("rejects primitive inputs of Proxy", async () => {
    const native = await instantiate(
      `
        export function rejectsPrimitives(): number {
          let count = 0;
          try { new Proxy(1 as any, {}); } catch (error) { if (error instanceof TypeError) count += 1; }
          try { new Proxy({} as any, "handler" as any); } catch (error) { if (error instanceof TypeError) count += 2; }
          return count;
        }
      `,
      "native-first",
    );

    expect(native.exports.rejectsPrimitives()).toBe(3);
  });

  it("keeps array and object result builders native instead of materializing JS intermediates", async () => {
    const native = await instantiate(
      `
        export function arrayValue(value: number): string {
          return [value, value + 1, value + 2].map(item => item * 2).join("-");
        }
        export function keys(value: number): string[] { return Object.keys({ value }); }
        export function assigned(value: number): any { return Object.assign({}, { value }); }
        export function spread(value: number): any { return { ...{ value }, next: value + 1 }; }
      `,
      "native-first",
    );

    expect(native.exports.arrayValue(2)).toBe("4-6-8");
    expect(native.exports.keys(3)).toEqual(["value"]);
    expect(native.exports.assigned(4).value).toBe(4);
    expect(native.exports.spread(5)).toMatchObject({ value: 5, next: 6 });
    const imports = wasmImports(native.result.binary).map((entry) => entry.name);
    expect(imports).not.toContain("__array_from_iter");
    expect(imports).not.toContain("__js_array_new");
    expect(imports).not.toContain("__js_array_push");
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("runs parse and URI string globals through their native providers", async () => {
    const source = `
      export function parsed(value: string): number { return parseInt(value, 16) + parseFloat(value); }
      export function uri(value: string): string { return decodeURIComponent(encodeURIComponent(value)); }
      export function escaped(value: string): string { return unescape(escape(value)); }
      export function malformed(): string {
        try { decodeURIComponent("%"); return "no error"; }
        catch (error) { return (error as Error).name; }
      }
    `;
    const host = await instantiate(source);
    const native = await instantiate(source, "native-first");

    expect(native.exports.parsed("10.5")).toBe(host.exports.parsed("10.5"));
    expect(native.exports.uri("a b/✓")).toBe(host.exports.uri("a b/✓"));
    expect(native.exports.escaped("a b/✓")).toBe(host.exports.escaped("a b/✓"));
    expect(native.exports.malformed()).toBe("URIError");
    const imports = wasmImports(native.result.binary).map((entry) => entry.name);
    for (const name of [
      "parseInt",
      "parseFloat",
      "decodeURI",
      "decodeURIComponent",
      "encodeURI",
      "encodeURIComponent",
      "escape",
      "unescape",
    ]) {
      expect(imports).not.toContain(name);
    }
    expect(native.result.hostImportInventory?.filter((entry) => entry.classification === "unknown")).toEqual([]);
  });

  it("presents a native async result as a JavaScript Promise only at the boundary", async () => {
    const native = await instantiate(
      `
        const shared = Promise.resolve(7);
        export function getShared(): Promise<number> { return shared; }
        export async function value(): Promise<number> { return await Promise.resolve(41).then(v => v + 1); }
        export async function recover(): Promise<number> { return await Promise.reject(4).catch(v => v + 1); }
      `,
      "native-first",
    );

    const value = native.exports.value();
    expect(value).toBeInstanceOf(Promise);
    await expect(value).resolves.toBe(42);
    await expect(native.exports.recover()).resolves.toBe(5);
    await expect(native.exports.getShared()).resolves.toBe(7);
  });

  it("runs dynamic operators as JavaScript does", async () => {
    const source = `
      export function add(left: any, right: any): any { return left + right; }
      export function loose(left: any, right: any): boolean { return left == right; }
      export function strict(left: any, right: any): boolean { return left === right; }
      export function less(left: any, right: any): boolean { return left < right; }
      export function objectAdd(): any {
        const value = { valueOf() { return 2; } };
        return (value as any) + 3;
      }
    `;
    const [js2, node] = [await js2Exports(source), nodeExports(source)];
    const values = ["1", "2", "10", "x", 0, 1, 10, true, false, null, undefined];
    for (const name of ["add", "loose", "strict", "less"])
      for (const left of values)
        for (const right of values) {
          const answers = [js2, node].map((exports) => exports[name]!(left, right));
          // A module hands some booleans over as 0 or 1.
          const [answer, expected] = name === "add" ? answers : answers.map(Number);
          expect(answer, `${name}(${String(left)}, ${String(right)})`).toBe(expected);
        }
    expect(js2.objectAdd!()).toBe(node.objectAdd!());
  });
});

/**
 * (#6979 S7-b) Per-family non-vacuity: every retired host-semantic import
 * family has a program that exercises it, compiles on the default profile, an
 * explicit native-first spelling and standalone with ZERO imports from that
 * family, and still computes what Node computes. String-producing programs
 * return a hash of their string so the comparison does not depend on the
 * boundary string representation of each profile.
 */
describe("#6979 retired host-semantic families stay native", () => {
  const HASH = `function hash(s: string): number {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000000007;
    return h;
  }`;
  const hash = (s: string): number => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000000007;
    return h;
  };
  type Family = { name: string; imports: RegExp; source: string; expected: () => unknown };
  const families: Family[] = [
    {
      name: "number_ / bigint_ formatting",
      imports: /^(number_|bigint_)/,
      source: `${HASH} export function run(): number {
        return hash((12.345).toFixed(2) + "|" + (255).toString(16) + "|" + (1234.5).toPrecision(6) + "|" +
          (0.00012).toExponential(1) + "|" + String(12345678901234567890n));
      }`,
      expected: () =>
        hash(
          (12.345).toFixed(2) +
            "|" +
            (255).toString(16) +
            "|" +
            (1234.5).toPrecision(6) +
            "|" +
            (0.00012).toExponential(1) +
            "|" +
            String(12345678901234567890n),
        ),
    },
    {
      name: "__call_ array callback bridges",
      imports: /^__call_/,
      source: `export function run(): number {
        const f: any = (x: number): number => x * 2;
        const doubled: number[] = [1, 2, 3].map(f);
        return doubled.filter((x) => x > 2).reduce((a, b) => a + b, 0);
      }`,
      expected: () =>
        [1, 2, 3]
          .map((x) => x * 2)
          .filter((x) => x > 2)
          .reduce((a, b) => a + b, 0),
    },
    {
      name: "__array_ / __js_array_ builders",
      imports: /^(__array_|__js_array_)/,
      source: `${HASH} export function run(): number {
        const a: any = [3, 1, 2];
        a.sort();
        return hash(a.join(",") + "|" + [...[7, 8].entries()].length + "|" + Array.of(1, 2, 3).length + "|" +
          [1, 2].concat([3]).length + "|" + a.includes(2));
      }`,
      expected: () => {
        const a: any = [3, 1, 2];
        a.sort();
        return hash(
          a.join(",") +
            "|" +
            [...[7, 8].entries()].length +
            "|" +
            Array.of(1, 2, 3).length +
            "|" +
            [1, 2].concat([3]).length +
            "|" +
            a.includes(2),
        );
      },
    },
    {
      name: "Promise_ / await driver",
      imports: /^(Promise_|__await)/,
      source: `export async function run(): Promise<number> {
        const a = await Promise.resolve(1);
        const b = await new Promise<number>((resolve) => resolve(2));
        return a + b + 3;
      }`,
      expected: () => 6,
    },
    {
      name: "__construct dynamic construction",
      imports: /^__construct/,
      source: `function F(this: any, x: number) { this.x = x; }
      export function run(): number { const C: any = F; return new C(4).x + 1; }`,
      expected: () => 5,
    },
    {
      name: "string_ methods",
      imports: /^string_/,
      source: `${HASH} export function run(): number {
        return hash("  Hello  ".trim().toUpperCase().split("L").join("-") + "|" + "abc".padStart(5, "*"));
      }`,
      expected: () => hash("  Hello  ".trim().toUpperCase().split("L").join("-") + "|" + "abc".padStart(5, "*")),
    },
    {
      name: "RegExp_ (no accelerator)",
      imports: /^RegExp_/,
      source: `${HASH} export function run(): number {
        return hash(/a(b+)c/.exec("xabbcx")![1]! + "|" + "a1b2".replace(/\\d/g, "#"));
      }`,
      expected: () => hash(/a(b+)c/.exec("xabbcx")![1]! + "|" + "a1b2".replace(/\d/g, "#")),
    },
    {
      name: "JSON_",
      imports: /^JSON_/,
      source: `${HASH} export function run(): number {
        return hash(JSON.stringify({ a: 1, b: [true, null] }) + JSON.parse("[1,2]").length);
      }`,
      expected: () => hash(JSON.stringify({ a: 1, b: [true, null] }) + JSON.parse("[1,2]").length),
    },
    {
      name: "Map_ / Set_ / WeakMap_ / WeakSet_",
      imports: /^(Map_|Set_|WeakMap_|WeakSet_)/,
      source: `export function run(): number {
        const m = new Map<string, number>([["a", 1]]); m.set("b", 2);
        const s = new Set<number>([1, 2, 2]);
        const k = {}; const w = new WeakMap<object, number>(); w.set(k, 3);
        const ws = new WeakSet<object>(); ws.add(k);
        return m.get("b")! + m.size + s.size + w.get(k)! + (ws.has(k) ? 1 : 0);
      }`,
      expected: () => 2 + 2 + 2 + 3 + 1,
    },
    {
      name: "parse* / URI / escape globals",
      imports: /^(parseInt|parseFloat|decodeURI|encodeURI|escape|unescape)/,
      source: `${HASH} export function run(): number {
        return hash(parseInt("ff", 16) + parseFloat("1.5") + "|" + encodeURIComponent("a b") + "|" +
          decodeURI("%41") + "|" + escape("a+b") + "|" + unescape("%41"));
      }`,
      expected: () =>
        hash(
          // biome-ignore lint/style/useNumericLiterals: the oracle must call the same global the program does
          parseInt("ff", 16) +
            parseFloat("1.5") +
            "|" +
            encodeURIComponent("a b") +
            "|" +
            decodeURI("%41") +
            "|" +
            escape("a+b") +
            "|" +
            unescape("%41"),
        ),
    },
    {
      name: "__defineProperty_ descriptors",
      imports: /^(__defineProperty_|__getOwnPropertyDescriptor)/,
      source: `export function run(): number {
        const o: any = {};
        Object.defineProperty(o, "x", { value: 4, enumerable: false });
        const d = Object.getOwnPropertyDescriptor(o, "x")!;
        return d.value + (d.enumerable ? 10 : 0) + Object.keys(o).length;
      }`,
      expected: () => 4,
    },
  ];
  const profiles = [
    { label: "default", options: {} },
    { label: "native-first", options: { semanticProviders: "native-first" as const } },
    { label: "standalone", options: { target: "standalone" as const } },
  ];
  for (const family of families) {
    for (const profile of profiles) {
      it(`${family.name} on ${profile.label}`, async () => {
        const result = await compile(family.source, {
          fileName: `issue-6979-${profile.label}.ts`,
          ...profile.options,
        });
        expect(result.success, result.errors.map((error) => error.message).join("; ")).toBe(true);
        const familyImports = wasmImports(result.binary).filter((entry) => family.imports.test(entry.name));
        expect(familyImports).toEqual([]);
        expect(result.hostImportSummary?.byClassification.unknown).toBe(0);
        const imports = buildCompiledImports(result);
        const { instance } = await WebAssembly.instantiate(result.binary, imports);
        imports.setInstance?.(instance);
        const exports = wrapCompiledExports(result, instance) as Record<string, () => unknown>;
        expect(await exports.run!()).toEqual(family.expected());
      });
    }
  }
});
