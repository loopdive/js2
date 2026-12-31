// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";
import { build, run } from "./helpers/web-page.js";

const source = `
function make(value) { return Function(value.slice(11)); }
export function exercise() {
  const form = document.createElement("form");
  form.setAttribute("action", "javascript:throw new Error('submit')");
  let message = "";
  try { make(form.action)(); } catch (error) { message = error.message; }
  let calls = 0;
  const other = "JavaScript:return typeof hidden";
  const hidden = 1;
  const value = { slice(i) { calls++; return other.slice(i); } };
  const a = make(value);
  const b = make(value);
  return [message, a(), a === b, calls].join("|");
}
export function replaced() {
  const saved = Function;
  globalThis.Function = (body) => () => "replaced " + body;
  try { return make("JavaScript:return typeof hidden")(); } finally { globalThis.Function = saved; }
}
`;

it.each(["standalone", "linear"] as const)(
  "checks the URL body and callee at execution on %s",
  async (target) => {
    const compiled = await build(source, target, { allowJs: true, fileName: "page.js", skipSemanticDiagnostics: true });
    const { api, window } = run(compiled);
    try {
      expect(api.exercise!()).toBe("submit|undefined|false|2");
      expect(api.replaced!()).toBe("replaced return typeof hidden");
    } finally {
      window.close();
    }
  },
  180000,
);

it("keeps script URL guesses local to one source, bounded and distinct", () => {
  const other = ts.createSourceFile(
    "other.js",
    `export const other="javascript:return 77";`,
    ts.ScriptTarget.Latest,
    true,
  );
  const texts = (code: string) => literalDynamicCodeTexts("entry.js", code, false, [other]).map((row) => row.pieces);
  expect(texts(source)).toEqual([["throw new Error('submit')"], ["return typeof hidden"]]);
  expect(texts(source.replace("function make(value)", "function make(value, Function)"))).toEqual([]);
  expect(texts(source.replace("value.slice(11)", "value.slice(1)"))).toEqual([]);
  expect(texts(source + Array.from({ length: 17 }, (_, n) => `"javascript:return ${n}";`).join(""))).toEqual([]);
});
it("numbers an imported module's literals before its local URL candidates", () => {
  const other = ts.createSourceFile(
    "other.js",
    source + 'export const late = Function("return 22");',
    ts.ScriptTarget.Latest,
    true,
  );
  const rows = literalDynamicCodeTexts("entry.js", 'const local = "javascript:return 21";', false, [other]);
  expect(rows.map(({ name, pieces }) => [name, pieces])).toEqual([
    ["<function:0>.js", undefined],
    ["<function:1>.js", ["throw new Error('submit')"]],
    ["<function:2>.js", ["return typeof hidden"]],
  ]);
});
