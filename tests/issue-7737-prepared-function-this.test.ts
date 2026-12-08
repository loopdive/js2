// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  '"use strict"; function f(){function g(){return typeof this;}return g()+":"+typeof this;}var out=f();',
  'var global=this;function f(){return this;}var out=f()===global ? "global" : "wrong";',
  'function f(){"use strict";return this;}var o={f:f};var out=f()===undefined&&o.f()===o ? "both" : "wrong";',
  'function f(n){"use strict";if(n===0)return this;return f(n-1);}var o={m:f};var out=o.m(1)===undefined&&o.m(0)===o ? "restored" : "wrong";',
  'function f(){"use strict";if(this!==undefined)throw "bad";throw "ok";}var o={m:function(){try{f();}catch(e){return this===o && e==="ok";}}};var out=o.m() ? "restored" : "wrong";',
  'function f(){"use strict";return this===undefined;}var out=Function("return f();")() ? "plain" : "wrong";',
  'function n(){return this instanceof Number;}function s(){return this instanceof String;}function b(){return this instanceof Boolean;}var out=n.call(42)&&s.call("text")&&b.call(false) ? "boxed" : "wrong";',
  'var global=this;function f(){return this===global;}var out=f.call(null)&&f.call(undefined) ? "global" : "wrong";',
  'function f(){return Object.prototype.toString.call(this);}var out=f.call("x")+f.call(1)+f.call(false);',
  'function f(){this[0]="ok";var data=this[0];return delete this[0] && data;}var out=f.call({});',
  'function f(){return this[0];}var o=Object.create(this,{"0":{value:"own"}});var out=f.call(o);',
  'function f(k){return this[k];}var o=Object.create(new String("x"),{"0":{value:"own"}});var out=f.call(o,"0");',
  'function f(k){return this[k];}String.prototype.extra="ok";var o=Object.create(new String("x"));var out=f.call(o,"extra");',
  'function f(k,v){this[k]=v;return this[k];}var o=Object.create(new String("x"));var out=f.call(o,"4","ok");',
])("binds the receiver as Node does", async (source) => {
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
});

it.each([
  ['function f(){return this[0];}var out=f.call("x");', "read '0'"],
  ['var o=Object.create(new String("x"));var out=o[0];', "read '0'"],
  ['var o=Object.create(new String("x"));o[0]="y";var out=o.hasOwnProperty("0");', "write '0'"],
  ['function f(k){return this[k];}var out=f.call(Object.create(new String("x")),"0");', "read with a computed key"],
])("guards virtual String indices on the receiver and its prototypes", async (source, operation) => {
  await abortsAtRunTime(
    source,
    runnerOptions(),
    `member ${operation} of an object that may be a String object: needs its index properties`,
    freshRealmOut,
  );
});

it("guards the host-specific tag of the implicit global receiver", async () => {
  await abortsAtRunTime(
    "function f(){return Object.prototype.toString.call(this);}var out=f();",
    runnerOptions(),
    "Object.prototype.toString of the global object",
    freshRealmOut,
  );
});
