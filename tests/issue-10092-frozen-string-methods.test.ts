// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10092: a string method is called without a look-up where the built-ins are frozen. Without the option, a program that
 * changes one by a way that spells no name still sees the change.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../src/runtime/wasmgc/values/builtin-function-layouts.js";
import { guardOrdinaryObject } from "../src/runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { FROZEN_OBJECT } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { REALM_BRAND } from "../src/shared/contracts/realm-brands.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";

/** A program whose function `get` can hand out `String.prototype`, as `reach` does. */
const REACH = `function get(o, k) { return o[k]; }
function reach() { return get(get("", "con" + "structor"), "proto" + "type"); }
function codes(s) { let sum = 0; for (let i = 0; i < s.length; i++) sum += s.charCodeAt(i); return sum; }
`;
/** `trim`, a function and what trims, by names the source does not spell where it uses them. */
const HIDDEN = `const K = get(["tr" + "im"], 0), F = function () { return "changed"; }; const use = (s) => s.trim().length;`;
/** Each body changes a method of `String.prototype` by a way that names neither. */
const PROGRAMS: Readonly<Record<string, string>> = {
  "a store": `${HIDDEN} reach()[K] = F; return use(" a ");`,
  "a removal": `${HIDDEN} delete reach()[K]; try { return use(" a "); } catch (e) { return 5; }`,
  "a copy": `${HIDDEN} const m = {}; m[K] = F; Object.assign(reach(), m); return use(" a ");`,
  "a copy to the named prototype": `${HIDDEN} const m = {}; m[K] = F; Object.assign(String.prototype, m); return use(" a ");`,
  "definitions by a map": `${HIDDEN} const m = {}; m[K] = { value: F }; Object.defineProperties(reach(), m); return use(" a ");`,
  "a hidden definition": `${HIDDEN} get(Object, "define" + "Property")(reach(), K, { value: F }); return use(" a ");`,
  "a hidden getter": `${HIDDEN} get(reach(), "__define" + "Getter__").call(reach(), K, function () { return F; }); return use(" a ");`,
  "a key from a charCodeAt of its own": `${HIDDEN} const o = {}; get(Object, "define" + "Property")(o, "charC" + "odeAt", { value: () => K }); reach()[o.charCodeAt(0)] = F; return use(" a ");`,
};

describe("#10092 changes that spell no name", () => {
  it.each(Object.entries(PROGRAMS))(
    "%s",
    async (_, body) => {
      const source = `${REACH}export function f() { ${body} }`;
      expect((await runAll(source, ["f"], "standalone")).values).toEqual([expected(source, "f")]);
    },
    180_000,
  );
});

/** What the quick paths of keys, copies, assignments and reads have to see on a prototype that is frozen. */
const FROZEN_PARENTS: Readonly<Record<string, string>> = {
  "listed keys": `const p = Object.freeze({ a: 1, b: 2 }); const o = Object.create(p); o.c = i; for (const k in o) out += k;`,
  "a read-only property": `const o = Object.create(Object.freeze({ a: 1 })); try { o.a = 2; } catch (e) { out += e.name; } out += o.a + Object.keys(o).length;`,
  "a copy onto a read-only property": `const o = Object.create(Object.freeze({ a: 1 })); try { Object.assign(o, { b: i, a: 2 }); } catch (e) { out += e.name; } out += o.a + o.b;`,
  "a setter": `const p = Object.freeze({ set a(v) { out += "set" + v; } }); const o = Object.create(p); o.a = i; Object.assign(o, { a: 7 }); out += Object.keys(o).length;`,
  "a name the realm fills on demand": `const o = Object.create(Math); out += o.max(i, 1) + String(o.PI > 3) + typeof o.hypot + ("trunc" in o); for (const k in o) out += k;`,
  "an object with a frozen method's name": `class A { constructor(v) { this.v = v; this.w = 1; } toString() { return "A" + this.v; } } const a = new A(i); a.extra = 2; for (const k in a) out += k; out += a + a.valueOf().w;`,
};

describe("#10092 the quick paths for plain objects", () => {
  const refusedFlags = (guard: readonly { op: string; value?: unknown }[]) =>
    guard.find(({ op }) => op === "i32.const")!.value as number;

  it("take a frozen prototype, unless its table is not complete", () => {
    const refused = refusedFlags(guardOrdinaryObject({ objectType: 0, stringWrapperType: undefined }, 0));
    expect(refused & (FROZEN_OBJECT | REALM_BRAND.hardened)).toBe(0);
    expect(refused & BUILTIN_IDENTITY_ONLY_FLAG).not.toBe(0);
  });
});

describe("#10092 frozen built-ins", () => {
  const compiled = async (source: string, freezeBuiltIns: boolean) => {
    const result = await compile(source, { fileName: "main.js", allowJs: true, freezeBuiltIns });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    return {
      value: (wrapCompiledExports(result, instance).f as () => unknown)(),
      looksUp: Buffer.from(result.binary).includes("try-read-string-prototype-data"),
    };
  };

  it("need no look-up of a method, whatever the program writes", async () => {
    const source = `${REACH}export function f() {
      const p = reach();
      try { p[get(["char" + "CodeAt"], 0)] = () => 7; } catch (e) { return codes("abc"); }
      return codes("abc") + 1000;
    }`;
    expect(await compiled(source, true)).toEqual({ value: 294, looksUp: false });
    expect(await compiled(source, false)).toEqual({ value: 1021, looksUp: true });
  }, 180_000);

  it("keep the methods that a library of the language replaced before", async () => {
    const source = `export function f() { return "i".toLocaleUpperCase("tr").charCodeAt(0); }`;
    expect((await compiled(source, true)).value).toBe("i".toLocaleUpperCase("tr").charCodeAt(0));
  }, 180_000);

  it.each([true, false])(
    "answer the same behind a frozen prototype, freezeBuiltIns: %s",
    async (freezeBuiltIns) => {
      const programs = Object.entries(FROZEN_PARENTS).map(
        ([title, body]) => `(() => { let out = "${title}: "; for (let i = 0; i < 3; i++) { ${body} } return out; })()`,
      );
      const source = `export function f() { return [${programs.join(",")}].join("\\n"); }`;
      expect((await compiled(source, freezeBuiltIns)).value).toBe(
        new Function(`"use strict"; ${source.replace("export", "return")}`)()(),
      );
    },
    180_000,
  );
});
