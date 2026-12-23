// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
afterEach(() => vi.restoreAllMocks());

it.each([
  [
    "evaluates each computed property once before the initializer, including symbols",
    `var log = "";
function mark(v) { log += v; return v; }
var key = { toString() { return mark("a"); } }, sym = Symbol("q");
var obj = { [key]: mark("b"), [mark("x")]: function() {}, [sym]() { return 7; },
get [mark("g")](){return this.a;}, set [mark("g")](v){this.a=v;}, [mark("u")]:function named(){} };
var d = Object.getOwnPropertyDescriptor(obj, "g");
var out = log + "|" + obj.g + "|" + obj[sym]() + "|" + obj[sym].name + "|" + obj.x.name + "|" + d.get.name + "|" + d.set.name + "|" + obj.u.name;
obj.g = 9;
out += "|" + obj.a; `,
  ],
  [
    "names a class from the current key",
    `var k=Symbol("wrong"); [k]=["actual"]; var obj={[k]:class {}, [k+"2"]:class Named {}}; var out=obj.actual.name+"|"+obj.actual2.name;`,
  ],
  [
    "computed __proto__ defines an own property",
    `var obj = {["__proto__"]: 42}; var out = "" + obj.__proto__ + "|" + Object.getOwnPropertyDescriptor(obj, "__proto__").value + "|" + (Object.getPrototypeOf(obj) === Object.prototype);`,
  ],
  [
    "reads an own getter with the original receiver once",
    `var n = 0; var obj = {get ["__proto__"](){ n++; return this.x; }, x: 7};
var out = obj.__proto__ + "|" + n;`,
  ],
  [
    "stops at a throwing key before evaluating the value or later properties",
    `var log = "";
var bad = {toString(){log+="k";throw 41;}};
try { var obj = { [bad]: (log+="v"), [(log+="later")]: 2 }; } catch(e) { log+=e; }
var out = log;`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), 180000);

it("preserves the missing root accessor abort on a mixed read", async () => {
  await abortsAtRunTime(
    "function read(v){ return v.__proto__; } read({});",
    runnerOptions(),
    "member read '__proto__' of an object needs Object.prototype's accessor",
  );
}, 180000);
