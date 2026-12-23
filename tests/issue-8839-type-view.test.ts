// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) Small programs with the types the compiler gives them, kept as `<program>.typed.ts` in
// tests/fixtures/type-view. After an intended change, `npx vitest run tests/issue-8839-type-view.test.ts -u` rewrites
// them.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";
import { annotateTypes } from "../scripts/annotate-types.mts";
import { type Spot, viewTypes } from "../scripts/lib/type-view/spots.mts";
import { stripAnnotations } from "../src/ir/text/annotate-source.js";
import { ts } from "../src/ts-api.js";

const directory = new URL("./fixtures/", import.meta.url);

/** `name: type` for every declared name and function of `source`, in source order. */
function typesOf(source: string): Record<string, string> {
  const named = ({ kind, node }: Spot): string => {
    const { name } = node as ts.NamedDeclaration;
    return kind === "result" ? `${name?.getText()}()` : name!.getText();
  };
  const spots = viewTypes("source.js", source).spots.filter(({ kind }) => kind !== "expression");
  return Object.fromEntries(spots.map((spot) => [named(spot), spot.type]));
}

describe("#8839 — the types behind a program", () => {
  for (const program of ["type-view/report.ts", "ir-text/closure.js", "ir-text/dynamic-add.js"]) {
    it(program, async () => {
      const source = stripAnnotations(readFileSync(new URL(program, directory), "utf8"));
      const typed = annotateTypes(basename(program), source);
      const name = basename(program).replace(/\.[jt]s$/, "");
      await expect(typed.source).toMatchFileSnapshot(new URL(`type-view/${name}.typed.ts`, directory).pathname);
      await expect(typed.statistic).toMatchFileSnapshot(new URL(`type-view/${name}.txt`, directory).pathname);
      expect(ts.transpileModule(typed.source, { reportDiagnostics: true }).diagnostics).toEqual([]);
    });
  }

  it("counts every store and every way a value can arrive", () => {
    const types = typesOf(`
      function mixed(a, b = "x") { a = a || null; return a; }
      mixed(1); mixed(2, true);
      function early() { var seen = late; var late = 1; return seen; }
      early();
      function none(x) { if (x) return; }
      none(1);
      function sum(p) { return p + 1; }
      const passed = sum;
      function spread(q) { return q; }
      spread(...[1]);
      function reads(r) { arguments[0] = "s"; return r; }
      reads(1);
      let swapped = function (s) { return 1; };
      const before = swapped(1);
      swapped = null;
      export function shown(t) { return -t; }
      function count() { let counter; counter = 1n; counter++; return counter; }
      count();
      const either = before ? [] : {};
      const text = \`\${either}\`;
    `);
    expect(types).toEqual({
      "mixed()": "number | null",
      a: "number | null",
      b: "boolean | string",
      "early()": "number | undefined",
      seen: "number | undefined",
      late: "number | undefined",
      "none()": "void",
      x: "number",
      "sum()": "number | string",
      p: "any",
      passed: "Function",
      "spread()": "any",
      q: "any",
      "reads()": "any",
      r: "any",
      swapped: "Function | null",
      "undefined()": "number",
      s: "any",
      before: "any",
      "shown()": "number",
      t: "any",
      "count()": "bigint | number | undefined",
      counter: "bigint | number | undefined",
      either: "Record<string, any> | any[]",
      text: "string",
    });
  });

  it("knows no name that eval can write", () => {
    expect(typesOf(`function f(code) { var local = "a"; eval(code); return local; } f("local = 1");`)).toMatchObject({
      code: "any",
      "f()": "any",
    });
  });

  it("writes an annotation where TypeScript takes one", () => {
    const { source } = annotateTypes(
      "source.js",
      "const id = x => x, o = { m(y) { return y; }, set n(z) {} };\nfor (const k in o) id(k);\ntry { o.m(1); } catch (e) { id(e); }\n",
    );
    expect(ts.transpileModule(source, { reportDiagnostics: true }).diagnostics).toEqual([]);
    expect(stripAnnotations(source)).toMatchInlineSnapshot(`
      "const id: Function = (x: any): any => x, o: Record<string, any> = { m(y: any): any { return y; }, set n(z: any) {} };
      for (const k in o) id(k);
      try { o.m(1); } catch (e: any) { id(e); }
      "
    `);
  });
});
