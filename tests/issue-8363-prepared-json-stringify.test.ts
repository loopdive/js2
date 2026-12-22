// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

// The harness's call: `JSON.stringify(v)` of a dynamic operand (from-ast defers an operand the checker types).
const JSON_OF = "function json(v) { return JSON.stringify(v); }\n";

it("serializes primitives: quoted strings with escapes, finite numbers, null and booleans", async () => {
  await agreesWithNode(
    `${JSON_OF}
var q = String.fromCharCode(34), bs = String.fromCharCode(92);
var text = json("a" + q + "b" + bs + "c" + String.fromCharCode(10, 9, 1) + String.fromCharCode(0xd800) + "z");
var out = String(text === q + "a" + bs + q + "b" + bs + bs + "c" + bs + "n" + bs + "t" + bs + "u0001" + bs + "ud800z" + q
  && json("") === q + q
  && json(1.5) === "1.5" && json(-0) === "0" && json(1e21) === "1e+21"
  && json(NaN) === "null" && json(Infinity) === "null" && json(-Infinity) === "null"
  && json(null) === "null" && json(true) === "true" && json(false) === "false");
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("serializes arrays and objects: nested containers, omitted members, null elements, quoted keys", async () => {
  await agreesWithNode(
    `${JSON_OF}
var q = String.fromCharCode(34);
var rows = [1, "a", null, undefined, function () {}, [2, [3]], { a: 1, b: undefined, c: { d: [] } }];
var keyed = {}; keyed["k" + q] = 0; keyed[2] = "two"; keyed[1] = "one";
var out = String(json(rows) === '[1,"a",null,null,null,[2,[3]],{"a":1,"c":{"d":[]}}]'
  && json([]) === "[]" && json({}) === "{}"
  && json(keyed) === '{"1":"one","2":"two","k\\\\' + q + '":0}'
  && json(JSON.parse('{"a":[1,2,{"b":null}],"c":"d"}')) === '{"a":[1,2,{"b":null}],"c":"d"}');
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("calls toJSON with the property key, unwraps Number, String and Boolean objects, and answers the method's value", async () => {
  await agreesWithNode(
    `${JSON_OF}
var stringify = JSON.stringify;
var dated = { toJSON: function (key) { return "key=" + key; } };
var counted = new Number(1); counted.valueOf = function () { return 9; };
var out = String(json(dated) === '"key="' && json({ x: dated }) === '{"x":"key=x"}'
  && json([dated]) === '["key=0"]'
  && json([new Number(3), new String("s"), new Boolean(false), counted]) === '[3,"s",false,9]'
  && stringify(undefined) === undefined && stringify(function () {}) === undefined
  && stringify({ a: [1] }, undefined, undefined) === '{"a":[1]}'
  && stringify({ a: [1] }, null, null) === '{"a":[1]}' && stringify([1], null) === '[1]');
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("throws the realm's TypeError for a cycle and serializes a shared reference twice", async () => {
  await agreesWithNode(
    `
var a = []; a[0] = a;
var o = { inner: {} }; o.inner.back = o;
var cyclicArray = false, cyclicObject = false;
try { JSON.stringify(a); } catch (e) { cyclicArray = e instanceof TypeError; }
try { JSON.stringify(o); } catch (e) { cyclicObject = e instanceof TypeError; }
var shared = { x: 1 };
var out = String(cyclicArray && cyclicObject && JSON.stringify([shared, { y: shared }]) === '[{"x":1},{"y":{"x":1}}]');
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("serializes a realm array the program's families do not list, and finds a cycle past an index on Array.prototype", async () => {
  // No array literal, `Array` read or key list: the program's object model holds no array family, the split answers one.
  await agreesWithNode(
    `${JSON_OF}
function parts(v) { return v.split(","); }
var out = json(parts("a,b"));
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
  // An index on %Array.prototype% makes the realm's array tail fast paths miss: the stack of open containers must not.
  await agreesWithNode(
    `${JSON_OF}
Array.prototype[0] = "inherited";
var o = {}; o.self = o;
var cyclic = false;
try { json(o); } catch (e) { cyclic = e instanceof TypeError; }
var out = String(cyclic && json({ a: [1] }) === '{"a":[1]}');
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 360000);

it("aborts at run time for a replacer or space, and for a one-argument call without a JSON text", async () => {
  await abortsAtRunTime(
    `var stringify = JSON.stringify; stringify({ a: 1 }, function (k, v) { return v; }, 2);`,
    runnerOptions(),
    "JSON.stringify with a replacer or space",
  );
  await abortsAtRunTime(
    `JSON.stringify(undefined);`,
    runnerOptions(),
    "JSON.stringify of a value without a JSON representation",
  );
}, 360000);

it("aborts at run time by name for a Date, whose built-in toJSON the realm has no body for, at the root and nested", async () => {
  // A program with function values: the dispatcher would otherwise call the realm's bodiless `Date.prototype.toJSON`.
  const closures = "var f = function () { return 1; }; f();\n";
  await abortsAtRunTime(
    `${JSON_OF}${closures}json(new Date(0));`,
    runnerOptions(),
    "JSON.stringify of a Date needs Date.prototype.toISOString",
  );
  await abortsAtRunTime(
    `${JSON_OF}${closures}json({ when: [new Date(0)] });`,
    runnerOptions(),
    "JSON.stringify of a Date needs Date.prototype.toISOString",
  );
}, 360000);

it("compiles a program with a Symbol binding of its own, whose refusal of the serializer stays the calling function's", async () => {
  // ToPrimitive of an object, which the serializer needs, refuses in such a program.
  const ownSymbol = `function g() { var Symbol = { a: "q" }; return Symbol.a; }\n`;
  const agrees = (body: string) => agreesWithNode(`${ownSymbol}${body}`, false, runnerOptions(), freshRealmOut);
  await agrees(`${JSON_OF}var out = g();`);
  await agrees(`${JSON_OF}var boxed = new Number(3); var out = g();`);
  // Read as a value, or called as a method on a branch the program does not take.
  await agrees(`var stringify = JSON.stringify; if (stringify.length !== 3) throw 1; var out = g();`);
  await agrees(
    `var f = [function () { return JSON.stringify; }];
var out = g();
if (out === "no") JSON.stringify({ a: 1 }, null);`,
  );
}, 360000);
