// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it, expect } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";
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
it("does not assume the standard conversion survives a reflective deletion", async () => {
  const source = `var f=function(){}; Function.prototype.toString=function(){return 'own';}; Reflect.deleteProperty(Function.prototype,'toString'); if(String(f)!=='[object Function]')throw 1;`;
  await abortsAtRunTime(
    source,
    runnerOptions(),
    "ToPrimitive of a function whose chain lost Function.prototype's toString: Object.prototype's, which the realm lacks",
    (text) => runInNewContext(text, constants.DONT_CONTEXTIFY),
  );
}, 180000);

it("stops a read of the root's toString it lacks after a reflective deletion", async () => {
  await abortsAtRunTime(
    "function f(){} Reflect.deleteProperty(Function.prototype,'toString'); var out = typeof f.toString;",
    runnerOptions(),
    "member read 'toString' of a function without it: Object.prototype's own, which the realm lacks",
    (text) => runInNewContext(text, constants.DONT_CONTEXTIFY),
  );
}, 180000);

// (#8338) Behind a deleted Function.prototype.toString lies the root's own, which (#8784) a spelled deletion makes the
// realm hold.
const DELETED = "function f(){} delete Function.prototype.toString;";
it.each([
  "typeof f.toString",
  "f.toString()",
  "typeof Math.max.toString",
  "String(f)",
  "'' + f + Math.max",
  "Object.prototype.toString.call(f) + (f < 1)",
  "String(Number(f))",
  "String(f < 1) + isNaN(f)",
  "typeof Object + typeof f.toString + f.toString()",
])(
  "answers as node after the deletion: %s",
  async (value) => {
    await agreesWithNode(`${DELETED} var out = ${value};`, true, runnerOptions(), freshRealmOut);
  },
  180000,
);

it("holds the values of a module with source functions in their internal form", async () => {
  // A sloppy `this` may be a BigInt object, whose type has one extern slot: the bag that keeps a text must differ.
  const source = "function f() { return this.a; } if (f.call({ a: 7 }) !== 7) throw 1;";
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.map(({ message }) => message)).toEqual([]);
  expect(result.wat).not.toMatch(/extern\.convert_any|any\.convert_extern/);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)));
  (exports.__module_init as () => void)();
}, 180000);
