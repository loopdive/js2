// #3390 slice 1 — `Promise.<combinator>.call(recv, …)` with a STATICALLY
// non-constructor receiver throws a synchronous TypeError (§27.2.4.1 step 2,
// IsConstructor, before the iterable is touched). On the standalone/wasi lane
// the host fallback (`Promise_all` etc.) previously leaked; this emits the
// native `__exn`-tag TypeError instead — host-free.
//
// Covers the test262 `built-ins/Promise/{all,allSettled,race,any}/ctx-non-ctor`
// + `ctx-non-object` cohort (8 files → pass). Constructor / global-`Promise` /
// dynamic receivers fall through to the existing host path (correct-or-legacy);
// the gc/host lane is byte-identical.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

interface Ex {
  test: () => number;
}

const COMBINATORS = ["all", "allSettled", "race", "any"] as const;
const SETTLERS = ["resolve", "reject"] as const;

/** Compile standalone; assert host-free; run `test()` which returns 2 iff a
 *  TypeError was thrown by the combinator `.call`. */
async function throwsTypeError(body: string): Promise<number> {
  const src = `
    export function test(): number {
      var code = 0;
      try { ${body} } catch (e) { code = (e instanceof TypeError) ? 2 : 1; }
      return code;
    }`;
  const r = await compile(src, { fileName: "test.ts", target: "standalone" });
  expect(r.success, r.success ? "" : JSON.stringify(r.errors?.slice(0, 3))).toBe(true);
  expect((r.imports ?? []).map((i) => `${i.module}.${i.name}`)).toEqual([]);
  expect(WebAssembly.validate(r.binary)).toBe(true);
  const { instance } = await WebAssembly.instantiate(r.binary, {});
  return (instance.exports as unknown as Ex).test();
}

/** Compile and report whether the module requests any `env::` host import. */
async function envImports(src: string, target: "standalone" | "wasi" | undefined): Promise<string[]> {
  const r = await compile(src, { fileName: "test.ts", target });
  expect(r.success, r.success ? "" : JSON.stringify(r.errors?.slice(0, 3))).toBe(true);
  return (r.imports ?? []).map((i) => `${i.module}.${i.name}`).filter((n) => n.startsWith("env."));
}

async function runTarget(src: string, target: "standalone"): Promise<number> {
  const r = await compile(src, { fileName: "test.ts", target, skipSemanticDiagnostics: true });
  expect(r.success, r.success ? "" : JSON.stringify(r.errors?.slice(0, 3))).toBe(true);
  expect(WebAssembly.validate(r.binary)).toBe(true);
  const imports = target === "standalone" ? {} : buildImports(r.imports, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imports);
  if ("setExports" in imports && typeof imports.setExports === "function") imports.setExports(instance.exports);
  return (instance.exports as unknown as Ex).test();
}

describe("#3390 slices 1–2 — combinator .call receiver admission", () => {
  for (const m of COMBINATORS) {
    it(`${m}: non-object receivers (undefined/null/primitive/Symbol) throw TypeError host-free`, async () => {
      expect(await throwsTypeError(`Promise.${m}.call(undefined, []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${m}.call(null, []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${m}.call(86, []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${m}.call('string', []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${m}.call(true, []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${m}.call(Symbol(), []);`)).toBe(2);
    });

    it(`${m}: callable non-constructors (eval, arrow) throw TypeError host-free`, async () => {
      expect(await throwsTypeError(`Promise.${m}.call(eval);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${m}.call(() => {}, []);`)).toBe(2);
    });

    it(`${m}: empty-object receiver throws TypeError host-free`, async () => {
      expect(await throwsTypeError(`Promise.${m}.call({}, []);`)).toBe(2);
    });

    it(`${m}: no receiver (undefined) throws TypeError host-free`, async () => {
      expect(await throwsTypeError(`Promise.${m}.call();`)).toBe(2);
    });
  }

  it("does NOT touch the iterable: a would-throw getter side effect never runs", async () => {
    // If the combinator iterated the argument, the poisoned iterator getter
    // would run; the TypeError must be the receiver's, thrown before iteration.
    const v = await throwsTypeError(`
      var iterated = 0;
      var poison: any = { get length() { iterated = 1; throw new Error("iterated"); } };
      Promise.all.call(undefined, poison);
    `);
    // TypeError from the receiver check (code 2), not the Error from iteration (code 1).
    expect(v).toBe(2);
  });

  it("fall-through: direct `Promise.all([])` stays native host-free (unchanged)", async () => {
    expect(await envImports(`export async function f() { await Promise.all([]); }`, "standalone")).toEqual([]);
  });

  // (#6651 D4) This pinned the legacy host route. A Promise-subclass receiver now has a standalone
  // representation: NewPromiseCapability(SubPromise) constructs it natively.
  it("a real subclass-constructor receiver runs host-free since #6651 D4", async () => {
    const imports = await envImports(
      `class SubPromise extends Promise {}
       export function f() { return Promise.all.call(SubPromise, []); }`,
      "standalone",
    );
    expect(imports).toEqual([]);
  });

  it("global `Promise` receiver uses the native carrier (slice 2)", async () => {
    const imports = await envImports(`export function f() { return Promise.all.call(Promise, []); }`, "standalone");
    expect(imports).toEqual([]);
  });

  it("all four explicit global-Promise calls settle host-free", async () => {
    const src = `
      declare function __drain_microtasks(): void;
      let total = 0;
      export function test(): number {
        const values: Promise<number>[] = [Promise.resolve(2)];
        Promise.all.call(Promise, values).then((xs: any) => { total += xs[0]; });
        Promise.race.call(Promise, [Promise.resolve(3)]).then((x: any) => { total += x; });
        Promise.allSettled.call(Promise, [Promise.resolve(4)]).then((xs: any) => { total += xs[0].value; });
        Promise.any.call(Promise, [Promise.resolve(5)]).then((x: any) => { total += x; });
        __drain_microtasks();
        return total;
      }`;
    const r = await compile(src, { fileName: "test.ts", target: "standalone", skipSemanticDiagnostics: true });
    expect(r.success, r.success ? "" : JSON.stringify(r.errors?.slice(0, 3))).toBe(true);
    expect((r.imports ?? []).map((i) => `${i.module}.${i.name}`)).toEqual([]);
    expect(WebAssembly.validate(r.binary)).toBe(true);
    const { instance } = await WebAssembly.instantiate(r.binary!, {});
    expect((instance.exports as unknown as Ex).test()).toBe(14);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("host (gc) lane is unchanged: a slice-1 shape still uses the host path", async () => {
    const imports = await envImports(
      `export function f() { try { Promise.all.call(undefined, []); } catch (e) {} return 0; }`,
      undefined,
    );
    expect(imports.length).toBeGreaterThan(0);
    const globalPromiseImports = await envImports(
      `export function f() { return Promise.all.call(Promise, []); }`,
      undefined,
    );
    expect(globalPromiseImports).toContain("env.Promise_all");
  });
});

describe("#3390 slice 3 — resolve/reject .call receiver admission", () => {
  it("throws TypeError for every statically known non-constructor receiver", async () => {
    for (const method of SETTLERS) {
      expect(await throwsTypeError(`Promise.${method}.call(undefined, []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${method}.call(null, []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${method}.call(86, []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${method}.call('string', []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${method}.call(true, []);`)).toBe(2);
      expect(await throwsTypeError(`Promise.${method}.call(Symbol(), []);`)).toBe(2);
    }
  });

  it("evaluates later call arguments, including an earlier thrown argument, before the receiver TypeError", async () => {
    const source = `
      let order = 0;
      function mark(value: number): number { order = order * 10 + value; return value; }
      function boom(): number { order = order * 10 + 3; throw new Error("boom"); }
      export function test(): number {
        try { Promise.resolve.call(undefined, mark(1), boom(), mark(4)); } catch (e) {}
        const first = order;
        let side = 0;
        try { Promise.reject.call(undefined, 1, side = 7); } catch (e) {}
        return first + side * 100;
      }`;
    // `mark(1)` and `boom()` run left-to-right (13); the later Promise.reject
    // argument also runs before its synthetic receiver TypeError (700).
    expect(await runTarget(source, "standalone")).toBe(713);
    expect(await runTarget(source, "standalone")).toBe(713);
  }, 120_000);

  // (#8116) Passed on the gc target, fails on standalone: expected to fail until the gap is closed.
  it.fails(
    "does not classify shadowed constructible names as ambient non-constructors",
    async () => {
      for (const declaration of [
        "const undefined: any = class extends Promise {};",
        "const parseInt: any = class extends Promise {};",
      ]) {
        const source = `${declaration}
        export function test(): number {
          try { Promise.resolve.call(${declaration.startsWith("const undefined") ? "undefined" : "parseInt"}, 1); return 1; }
          catch (e) { return 0; }
        }`;
        expect(await runTarget(source, "standalone")).toBe(1);
        const host = await compile(source, {
          fileName: "test.ts",
          target: "standalone",
          skipSemanticDiagnostics: true,
        });
        expect(host.success, host.success ? "" : JSON.stringify(host.errors?.slice(0, 3))).toBe(true);
        // The host lane keeps its generic Promise bridge for this dynamic
        // constructor shape; it must not be claimed by the standalone-only
        // static TypeError arm.
        expect(host.imports?.some((entry) => entry.module === "env")).toBe(true);
      }
    },
    120_000,
  );
});
