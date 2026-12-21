// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it, expect, describe } from "vitest";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";
import { retainedSourceText } from "../src/ir/functions/function-object-lowering.js";
import { ts } from "../src/ts-api.js";
import { runInNewContext, constants } from "node:vm";

it.each([
  "if(String(f)!=='function /* kept */ f ( ) {}')throw 1; function /* kept */ f ( ) {}",
  "function f() {} if(f+1!=='function f() {}1')throw 1;",
  "var f=function /* exact */ ( ) { return 1; }; if(String(f)!=='function /* exact */ ( ) { return 1; }') throw 1;",
  "var f=() => 5; if(String(f)!=='() => 5') throw 1;",
  "class C { [function () {}](){return 2;} static [() => 4](){return 3;} } if(new C()['function () {}']()!==2 || C['() => 4']()!==3)throw 1;",
  "var f=function () {}; f.toString=function(){return 'own';}; if(String(f)!=='own')throw 1;",
  "Function.prototype.toString=function(){return 'inherited';}; var f=function () {}; if(String(f)!=='inherited')throw 1;",
  "var n=0; var f=function () {}; f.toString=function(){n++;throw 7;}; try{String(f);throw 2;}catch(e){if(e!==7 || n!==1)throw 3;}",
  "var f=function () {}; f.valueOf=function(){return 8;}; if(f+1!==9 || String(f)!=='function () {}')throw 1;",
  // A deletion under another literal key cannot remove Function.prototype.toString.
  "var o={a:1}; delete o.a; var f=function () {}; if(String(f)!=='function () {}')throw 1;",
])(
  "preserves source and observable conversions in %s",
  async (source) => {
    runInNewContext(source, constants.DONT_CONTEXTIFY);
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
  180000,
);

it("refuses a computed function key without a startup unit", async () => {
  expect(await preparedScriptRefusal("class C { [function(){}](){} }", "test.js", TEST262_SCRIPT)).toContain(
    "computed function key without an enclosing initializer",
  );
});

describe("what ends at the run-time abort", () => {
  // The realm holds Function.prototype.toString by absence, so a deletion that may remove it cannot be told apart.
  it.each([
    "delete Function.prototype.toString",
    "Reflect.deleteProperty(Function.prototype,'toString')",
    "var k='toString'; delete Function.prototype[k]",
  ])(
    "%s, by its own reason",
    async (deletion) => {
      const source = `var f=function(){}; Function.prototype.toString=function(){return 'own';}; ${deletion}; if(String(f)!=='[object Function]')throw 1;`;
      await abortsAtRunTime(
        source,
        runnerOptions(),
        "ToString of a function in a program that may delete Function.prototype.toString",
        (text) => runInNewContext(text, constants.DONT_CONTEXTIFY),
      );
    },
    180000,
  );

  it("a bound function, which carries no text", async () => {
    await abortsAtRunTime(
      "var f=function(){}; var out=String(f.bind(null));",
      runnerOptions(),
      "ToString of a function: its source text, which the closure does not carry",
    );
  });
});

describe("the text a declaration retains", () => {
  const declared = (text: string, fileName = "t.js") => {
    const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    return file.statements.find(ts.isFunctionDeclaration)!;
  };
  it.each([
    ["export function f() {}", "function f() {}"],
    ["export default async function g() {}", "async function g() {}"],
    ["export default function () {}", "function () {}"],
    ["function /* c */ h ( ) { }", "function /* c */ h ( ) { }"],
  ])("%s → %s", (text, want) => expect(retainedSourceText(declared(text))).toBe(want));
  it("is none for a TypeScript file, whose text spells types", () => {
    const file = ts.createSourceFile("t.ts", "function f(x: number) {}", ts.ScriptTarget.ES2022, true);
    expect(retainedSourceText(file.statements.find(ts.isFunctionDeclaration)!)).toBeUndefined();
  });
});

it("embeds no text where no conversion of the program reads one", async () => {
  const compiled = async (comment: string) => {
    const result = await compileAfterRpc(
      `var f = function () { ${comment} return 1; }; var out = f();`,
      runnerOptions(),
    );
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    return result.binary!.byteLength;
  };
  // The two programs differ only in the length of a comment inside the function: with the text dropped, their
  // binaries are the same size; a program that converts the function keeps it, so its size follows the comment.
  expect(await compiled("")).toBe(await compiled(`/* ${"x".repeat(200)} */`));
}, 180000);
