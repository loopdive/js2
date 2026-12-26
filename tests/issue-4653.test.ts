// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#4653) `language/statements/function` residual — the three families this
// issue originally closed, plus executable pins for the remaining measured
// roots. The call-dispatch residual is repaired by the focused alias arm below.
//
// Scoped sweep, standalone lane, over `language/statements/function` +
// `language/statements/{return,try}` (668 files), run by the same driver on
// both arms (`runTest262File(…, "standalone")`):
//
//   | state                    | pass | fail | compile_error |
//   | ------------------------ | ---- | ---- | ------------- |
//   | base (c42bdbe3e)         | 611  |  56  |       1       |
//   | this branch, as swept    | 604  |  53  |      11       |
//   | this branch, CORRECTED   | 614  |  53  |       1       |
//
// +3 flips, zero regressions. The correction is not a rounding: the raw
// after-sweep reported ten `pass -> compile_error` rows, every one of them a
// `compilation timeout` at 24-54 s with the box at load 17-21 (five lanes
// sweeping). A timeout is a measurement failure, not a status, and
// `runTest262File`'s timeout is post-hoc — it cannot interrupt a slow compile.
// All ten were re-run SERIALLY at 120 s on BOTH arms and pass on both; the
// three flips were re-run in the same pass and hold in both directions.
//
// Every pin here compiles a SCRIPT and runs its `__module_init`, not a wrapped
// `export function test()`. That is load-bearing for two of the three families:
// the fnctor recogniser admits only a TOP-LEVEL `var F; F = function(){}`, and
// the redeclared-function slot is a MODULE global. A pin wrapped in a function
// would compile a different program from the one the defect lives in.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { readThrownValue } from "../scripts/lib/wasm-exn-render.mjs";
import { runTest262File } from "./test262-runner.js";
import { expectScriptCompletes, itCompletesAsNode, TEST262_ASSERT } from "./helpers/answers-as-node.js";

/**
 * Compile `source` as a standalone SCRIPT and run its top-level initializer.
 * Resolves to `null` when it completed, or the thrown message. The scripts below
 * `throw` on a wrong answer, so the pin's assertion is `null`.
 */
async function runScript(source: string): Promise<string | null> {
  const result = await compile(source, {
    allowJs: true,
    fileName: "issue-4653.js",
    skipSemanticDiagnostics: true,
    target: "standalone",
    deferTopLevelInit: true,
  });
  expect(result.success, result.errors.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
  let instance: WebAssembly.Instance;
  try {
    instance = (await WebAssembly.instantiate(result.binary, {})).instance;
  } catch (err) {
    return `instantiate: ${err instanceof Error ? err.message : String(err)}`;
  }
  const moduleInit = (instance.exports as Record<string, unknown>).__module_init;
  if (typeof moduleInit !== "function") return "no __module_init export";
  try {
    moduleInit();
  } catch (err) {
    const decoded = readThrownValue(err, { instance }).text;
    return decoded || (err instanceof Error ? err.message : String(err));
  }
  return null;
}

describe("#4653 residuals — measured standalone", () => {
  // Same environment, eval-local spelling.
  it("(#4662) `++` on an eval-LOCAL var resolves inside a function", async () => {
    expect(
      await runScript(`
        function host() { return eval("var i = 0; i++; i"); }
        if (host() !== 1) throw new Error("host() === " + String(host()));
      `),
    ).toBe(null);
  });

  it("routes a with-scoped var function initializer through the object environment", async () => {
    const result = await runTest262File(
      resolve("test262/test/language/statements/function/S13.2.2_A17_T3.js"),
      "issue-4653-residual",
      120_000,
      "standalone",
    );
    expect(result.status, result.error).toBe("pass");
  });
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "does not invoke an Object.prototype setter while enumerating": `var __n = 0; for (var __i = 0; __i < 3; __i++) { __n += __i; } /* __n === 3 */
var data = "data";
Object.defineProperty(Object.prototype, "constructor", {
  get: function () { return 100 + __n; },
  set: function (v) { data = v; },
  configurable: true
});
var fun = function () {};
var visited = 0;
for (var k in fun.prototype) { visited++; }
if (data !== "data") {
  throw new Error("for-in invoked the inherited setter: data=" + String(data));
}`,
  "still yields a two-level own name exactly once": `var __n = 0; for (var __i = 0; __i < 3; __i++) { __n += __i; } /* __n === 3 */
var proto = { a: 1, b: 2 };
var child = Object.create(proto);
child.a = __n;
var aCount = 0, total = 0;
for (var k in child) { total++; if (k === "a") aCount++; }
if (aCount !== 1) throw new Error("shadowed key yielded " + aCount + " times");
if (total !== 2) throw new Error("expected 2 keys, saw " + total);`,
  "lets a NON-enumerable own property shadow an inherited enumerable one": `var __n = 0; for (var __i = 0; __i < 3; __i++) { __n += __i; } /* __n === 3 */
var proto = { hidden: 1 };
var child = Object.create(proto);
Object.defineProperty(child, "hidden", { value: __n, enumerable: false, configurable: true });
var seen = 0;
for (var k in child) { if (k === "hidden") seen++; }
if (seen !== 0) throw new Error("non-enumerable own key did not shadow; seen=" + seen);`,
  "links `new F()` to the object assigned to F.prototype": `var __n = 0; for (var __i = 0; __i < 3; __i++) { __n += __i; } /* __n === 3 */
var CUBE, FACTORY, device;
CUBE = "cube" + __n;
FACTORY = function () {};
FACTORY.prototype = { shape: CUBE, printShape: function () { return this.shape; } };
device = new FACTORY();
if (device.printShape === undefined) throw new Error("printShape is undefined");
if (device.printShape() !== CUBE) throw new Error("printShape() === " + device.printShape());
if (Object.getPrototypeOf(device) !== FACTORY.prototype) throw new Error("[[Prototype]] is not F.prototype");`,
  "leaves `var F = function(){}` alone": `var __n = 0; for (var __i = 0; __i < 3; __i++) { __n += __i; } /* __n === 3 */
var B = function () {};
B.prototype = { shape: "cube" + __n, printShape: function () { return this.shape; } };
var b = new B();
if (b.printShape() !== "cube3") throw new Error("printShape() === " + b.printShape());`,
  "declines a twice-assigned binding without breaking it": `var __n = 0; for (var __i = 0; __i < 3; __i++) { __n += __i; } /* __n === 3 */
var C;
C = function () { this.tag = "first"; };
C = function () { this.tag = "second" + __n; };
var c = new C();
if (c.tag !== "second3") throw new Error("tag === " + String(c.tag));`,
  "stores the LAST declaration's result, not the first signature's type": `var __n = 0; for (var __i = 0; __i < 3; __i++) { __n += __i; } /* __n === 3 */
function dup() { return 1; }
var storedFn = dup;
var first = dup();
function dup() { return "A" + __n; }
var second = dup();
if (storedFn !== dup) throw new Error("the two declarations are not one binding");
if (first !== second) throw new Error("first=" + String(first) + " second=" + String(second));
if (second !== "A3") throw new Error("second === " + String(second));`,
  "leaves a singly-declared numeric helper on its numeric slot": `var __n = 0; for (var __i = 0; __i < 3; __i++) { __n += __i; } /* __n === 3 */
function once() { return 2 + __n; }
var n = once();
if (n + 1 !== 6) throw new Error("n + 1 === " + (n + 1));
if (typeof n !== "number") throw new Error("typeof n === " + typeof n);`,
  "keeps an omitted named `arguments` parameter undefined": `var arguments = "The Ultimate Question";
function __func(arguments) { return arguments; }
if (typeof __func() !== "undefined") throw new Error("typeof __func() was not undefined");
if (__func("The Ultimate Question") !== "The Ultimate Question") {
  throw new Error("supplied arguments value was not preserved");
}`,
  "concatenates a surplus string through an arguments-observing IIFE": `var x = (function __func(arg) { return arg + arguments[1]; })(1, "1");
if (x !== "11") throw new Error("x === " + String(x));
if (typeof __func !== "undefined") throw new Error("IIFE name leaked");`,
  "`with (arguments)` resolves the non-enumerable `callee`": `var callee = 0;
var obj = { callee: "a" };
var result = (function () {
  with (arguments) { callee = 1; }
  return arguments;
})(obj);
if (callee !== 0) throw new Error("outer callee === " + callee);
if (result.callee !== 1) throw new Error("arguments.callee === " + String(result.callee));`,
  "residual, with-scope) a re-declared `with` target re-proves its key set": `var a = 1, b = "a";
var obj = { a: 2 };
with (obj) { var f = function () { return a; }; }
var first = f();
var obj = { a: 3, b: "b" };
with (obj) { var f = function () { return b; }; }
if (first !== 2) throw new Error("first === " + String(first));
if (f() !== "b") throw new Error("second === " + String(f()));`,
  "call-dispatch) calling a non-callable instance throws TypeError": `function PROTO() {}
PROTO.type = "flower";
function FACTORY() {}
FACTORY.prototype = PROTO;
var rose = new FACTORY();
var kind = "no-throw";
try { rose(); } catch (e) { kind = (e instanceof TypeError) ? "TypeError" : "other:" + String(e); }
if (kind !== "TypeError") throw new Error("threw " + kind);`,
  "keeps a reassigned instance alias callable": `function FACTORY() {}
var rose = new FACTORY();
rose = function () { return "callable"; };
if (rose() !== "callable") throw new Error("rose() was not callable");`,
  "`++` on a Function-mint PARAMETER resolves": `function host() { return new Function("p", "p++; return p;")(1); }
if (host() !== 2) throw new Error("host() === " + String(host()));`,
  "`++` on a mint parameter resolves at MODULE TOP LEVEL too": `var mint = new Function("p", "p++; return p;");
if (mint(1) !== 2) throw new Error("mint(1) === " + String(mint(1)));`,
  "`++` on an ENCLOSING-FUNCTION local resolves inside eval": `function host() { var d = 0; eval("d++;"); return d; }
if (host() !== 1) throw new Error("host() === " + String(host()));`,
  "binds a Function parameter for a plain read and for `p = p + 1`": `function host() {
  if (new Function("p", "return p;")(7) !== 7) throw new Error("plain read");
  if (new Function("p", "return p + 1;")(1) !== 2) throw new Error("read + add");
  if (new Function("p", "p = p + 1; return p;")(1) !== 2) throw new Error("compound assign");
  if (new Function("x", "y", "return y;")(1, 2) !== 2) throw new Error("two params");
  return 1;
}
if (host() !== 1) throw new Error("host() === " + String(host()));`,
  "increments a MODULE-environment binding from inside an eval in a function": `var d = 0;
function host() { eval("while (d < 3) { d++; }"); return d; }
if (host() !== 3) throw new Error("d === " + String(host()));`,
  "reads and compound-assigns a function-env binding from inside an eval": `function host() {
  var d = 41;
  if (eval("d + 1") !== 42) throw new Error("read");
  var e = 0;
  eval("e = e + 1;");
  if (e !== 1) throw new Error("compound assign, e === " + String(e));
  return 1;
}
if (host() !== 1) throw new Error("host() === " + String(host()));`,
  "`fun.prototype` is an own property, not an inherited accessor": `// Copyright (C) 2017 Ecma International.  All rights reserved.
// This code is governed by the BSD license found in the LICENSE file.
/*---
description: |
    Collection of functions used to safely verify the correctness of
    property descriptors.
defines:
  - verifyProperty
  - verifyCallableProperty
  - verifyAccessorProperty
  - verifyEqualTo # deprecated
  - verifyWritable # deprecated
  - verifyNotWritable # deprecated
  - verifyEnumerable # deprecated
  - verifyNotEnumerable # deprecated
  - verifyConfigurable # deprecated
  - verifyNotConfigurable # deprecated
  - verifyPrimordialProperty
  - verifyPrimordialCallableProperty
  - verifyPrimordialAccessorProperty
---*/

// @ts-check

// Capture primordial functions and receiver-uncurried primordial methods that
// are used in verification but might be destroyed *by* that process itself.
var __isArray = Array.isArray;
var __defineProperty = Object.defineProperty;
var __getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
var __getOwnPropertyNames = Object.getOwnPropertyNames;
var __join = Function.prototype.call.bind(Array.prototype.join);
var __push = Function.prototype.call.bind(Array.prototype.push);
var __hasOwnProperty = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
var __propertyIsEnumerable = Function.prototype.call.bind(Object.prototype.propertyIsEnumerable);
var nonIndexNumericPropertyName = Math.pow(2, 32) - 1;

/**
 * @param {object} obj
 * @param {string|symbol} name
 * @param {PropertyDescriptor|undefined} desc
 * @param {object} [options]
 * @param {boolean} [options.label]
 * @param {boolean} [options.restore] revert mutations from verifying writable/configurable
 */
function verifyProperty(obj, name, desc, options) {
  assert(
    arguments.length > 2,
    'verifyProperty should receive at least 3 arguments: obj, name, and descriptor'
  );
  var label = options && options.label || String(name);

  var originalDesc = __getOwnPropertyDescriptor(obj, name);

  // Allows checking for undefined descriptor if it's explicitly given.
  if (desc === undefined) {
    assert.sameValue(
      originalDesc,
      undefined,
      label + " descriptor should be undefined"
    );

    // desc and originalDesc are both undefined, problem solved;
    return true;
  }

  assert(__hasOwnProperty(obj, name), label + " should be an own property");

  assert.notSameValue(
    desc,
    null,
    "The desc argument should be an object or undefined, null"
  );

  assert.sameValue(
    typeof desc,
    "object",
    "The desc argument should be an object or undefined, " + String(desc)
  );

  var names = __getOwnPropertyNames(desc);
  for (var i = 0; i < names.length; i++) {
    assert(
      names[i] === "value" ||
        names[i] === "writable" ||
        names[i] === "enumerable" ||
        names[i] === "configurable" ||
        names[i] === "get" ||
        names[i] === "set",
      "Invalid descriptor field: " + names[i]
    );
  }

  var failures = [];

  if (__hasOwnProperty(desc, 'value')) {
    if (!isSameValue(desc.value, originalDesc.value)) {
      __push(failures, label + " descriptor value should be " + String(desc.value));
    }
    if (!isSameValue(desc.value, obj[name])) {
      __push(failures, label + " value should be " + String(desc.value));
    }
  }

  if (__hasOwnProperty(desc, 'enumerable') && desc.enumerable !== undefined) {
    if (desc.enumerable !== originalDesc.enumerable ||
        desc.enumerable !== isEnumerable(obj, name)) {
      __push(failures, label + " descriptor should " + (desc.enumerable ? '' : 'not ') + "be enumerable");
    }
  }

  // Operations past this point are potentially destructive!

  if (__hasOwnProperty(desc, 'writable') && desc.writable !== undefined) {
    if (desc.writable !== originalDesc.writable ||
        desc.writable !== isWritable(obj, name)) {
      __push(failures, label + " descriptor should " + (desc.writable ? '' : 'not ') + "be writable");
    }
  }

  if (__hasOwnProperty(desc, 'configurable') && desc.configurable !== undefined) {
    if (desc.configurable !== originalDesc.configurable ||
        desc.configurable !== isConfigurable(obj, name)) {
      __push(failures, label + " descriptor should " + (desc.configurable ? '' : 'not ') + "be configurable");
    }
  }

  if (failures.length) {
    assert(false, __join(failures, '; '));
  }

  if (options && options.restore) {
    __defineProperty(obj, name, originalDesc);
  }

  return true;
}

function isConfigurable(obj, name) {
  try {
    delete obj[name];
  } catch (e) {
    if (!(e instanceof TypeError)) {
      throw new Test262Error("Expected TypeError, got " + e);
    }
  }
  return !__hasOwnProperty(obj, name);
}

function isEnumerable(obj, name) {
  var stringCheck = false;

  if (typeof name === "string") {
    for (var x in obj) {
      if (x === name) {
        stringCheck = true;
        break;
      }
    }
  } else {
    // skip it if name is not string, works for Symbol names.
    stringCheck = true;
  }

  return stringCheck && __hasOwnProperty(obj, name) && __propertyIsEnumerable(obj, name);
}

function isSameValue(a, b) {
  if (a === 0 && b === 0) return 1 / a === 1 / b;
  if (a !== a && b !== b) return true;

  return a === b;
}

function isWritable(obj, name, verifyProp, value) {
  var unlikelyValue = __isArray(obj) && name === "length" ?
    nonIndexNumericPropertyName :
    "unlikelyValue";
  var newValue = value || unlikelyValue;
  var hadValue = __hasOwnProperty(obj, name);
  var oldValue = obj[name];
  var writeSucceeded;

  if (arguments.length < 4 && newValue === oldValue) {
    newValue = newValue + "2";
  }

  try {
    obj[name] = newValue;
  } catch (e) {
    if (!(e instanceof TypeError)) {
      throw new Test262Error("Expected TypeError, got " + e);
    }
  }

  writeSucceeded = isSameValue(obj[verifyProp || name], newValue);

  // Revert the change only if it was successful (in other cases, reverting
  // is unnecessary and may trigger exceptions for certain property
  // configurations)
  if (writeSucceeded) {
    if (hadValue) {
      obj[name] = oldValue;
    } else {
      delete obj[name];
    }
  }

  return writeSucceeded;
}

/**
 * Verify that there is a function of specified name, length, and containing
 * descriptor associated with \`obj[name]\` and following the conventions for
 * built-in objects.
 *
 * @param {object} obj
 * @param {string|symbol} name
 * @param {string} [functionName] defaults to name for strings, \`[\${name.description}]\` for symbols
 * @param {number} functionLength
 * @param {PropertyDescriptor} [desc] defaults to data property conventions (writable, non-enumerable, configurable)
 * @param {object} [options]
 * @param {boolean} [options.label]
 * @param {typeof verifyProperty} [options.verifyProperty]
 * @param {boolean} [options.restore] revert mutations from verifying writable/configurable
 */
function verifyCallableProperty(obj, name, functionName, functionLength, desc, options) {
  var label = options && options.label || String(name);
  var propertyVerifier = options && options.verifyProperty || verifyProperty;

  var value = obj && obj[name];

  assert.sameValue(typeof value, "function", label + " should be a function");

  // Every other data property described in clauses 19 through 28 and in
  // Annex B.2 has the attributes { [[Writable]]: true, [[Enumerable]]: false,
  // [[Configurable]]: true } unless otherwise specified.
  // https://tc39.es/ecma262/multipage/ecmascript-standard-built-in-objects.html
  if (desc === undefined) {
    desc = {
      writable: true,
      enumerable: false,
      configurable: true,
      value: value
    };
  } else if (!__hasOwnProperty(desc, "value") && !__hasOwnProperty(desc, "get")) {
    desc.value = value;
  }

  propertyVerifier(obj, name, desc, options);

  if (functionName === undefined) {
    if (typeof name === "symbol") {
      functionName = "[" + name.description + "]";
    } else {
      functionName = name;
    }
  }
  // Unless otherwise specified, the "name" property of a built-in function
  // object has the attributes { [[Writable]]: false, [[Enumerable]]: false,
  // [[Configurable]]: true }.
  // https://tc39.es/ecma262/multipage/ecmascript-standard-built-in-objects.html#sec-ecmascript-standard-built-in-objects
  // https://tc39.es/ecma262/multipage/ordinary-and-exotic-objects-behaviours.html#sec-setfunctionname
  propertyVerifier(value, "name", {
    value: functionName,
    writable: false,
    enumerable: false,
    configurable: desc.configurable
  }, { label: label + " name", restore: options && options.restore });

  // Unless otherwise specified, the "length" property of a built-in function
  // object has the attributes { [[Writable]]: false, [[Enumerable]]: false,
  // [[Configurable]]: true }.
  // https://tc39.es/ecma262/multipage/ecmascript-standard-built-in-objects.html#sec-ecmascript-standard-built-in-objects
  // https://tc39.es/ecma262/multipage/ordinary-and-exotic-objects-behaviours.html#sec-setfunctionlength
  propertyVerifier(value, "length", {
    value: functionLength,
    writable: false,
    enumerable: false,
    configurable: desc.configurable
  }, { label: label + " length", restore: options && options.restore });
}

/**
 * Verify that there is an accessor property associated with \`obj[name]\` and
 * following the conventions for built-in objects.
 *
 * @param {object} obj
 * @param {string|symbol} name
 * @param {object} desc
 * @param {boolean} [desc.enumerable] defaults to accessor property conventions (non-enumerable)
 * @param {boolean} [desc.configurable] defaults to accessor property conventions (configurable)
 * @param {undefined | Function | {name?: string|symbol, length?: number}} [desc.get] if an object,
 *   absent fields default to getter conventions (name derived from the property key with a "get "
 *   prefix, length 0)
 * @param {undefined | Function | {name?: string|symbol, length?: number}} [desc.set] if an object,
 *   absent fields default to getter conventions (name derived from the property key with a "set "
 *   prefix, length 1)
 * @param {object} [options]
 * @param {boolean} [options.label]
 * @param {typeof verifyProperty} [options.verifyProperty]
 * @param {typeof verifyCallableProperty} [options.verifyCallableProperty]
 * @param {boolean} [options.restore] revert mutations from verifying property attributes
 */
function verifyAccessorProperty(obj, name, desc, options) {
  var checkGet = __hasOwnProperty(desc, "get");
  var checkSet = __hasOwnProperty(desc, "set");
  assert(
    checkGet || checkSet,
    'verifyAccessorProperty requires at least one of "get" and "set"'
  );
  var label = options && options.label || String(name);
  var propertyVerifier = options && options.verifyProperty || verifyProperty;
  var callabilityVerifier = options && options.verifyCallableProperty || verifyCallableProperty;

  var originalDesc = __getOwnPropertyDescriptor(obj, name);

  // Every built-in function object, including constructors, has a "name"
  // property whose value is a String. Unless otherwise specified, this value is
  // the name that is given to the function in this specification. Functions
  // that are identified as anonymous functions use the empty String as the
  // value of the "name" property. For functions that are specified as
  // properties of objects, the name value is the property name string used to
  // access the function. Functions that are specified as get or set accessor
  // functions of built-in properties have "get" or "set" (respectively) passed
  // to the prefix parameter when calling CreateBuiltinFunction.
  //
  // The value of the "name" property is explicitly specified for each built-in
  // functions whose property key is a Symbol value. If such an explicitly
  // specified value starts with the prefix "get " or "set " and the function
  // for which it is specified is a get or set accessor function of a built-in
  // property, the value without the prefix is passed to the name parameter, and
  // the value "get" or "set" (respectively) is passed to the prefix parameter
  // when calling CreateBuiltinFunction.
  // https://tc39.es/ecma262/multipage/ecmascript-standard-built-in-objects.html
  if (checkGet) {
    var expectGetter = desc.get;
    var getterLabel = label + " getter";
    if (expectGetter === undefined || typeof expectGetter === "function") {
      assert.sameValue(originalDesc.get, expectGetter, getterLabel);
    } else {
      var getterName = expectGetter.name;
      if (getterName === undefined) {
        getterName = "get " + (typeof name === "symbol" ? "[" + name.description + "]" : name);
      }
      var getterLength = expectGetter.length !== undefined ? expectGetter.length : 0;
      var getterOptions = { label: getterLabel };
      callabilityVerifier(originalDesc, "get", getterName, getterLength, {}, getterOptions);
    }
  }
  if (checkSet) {
    var expectSetter = desc.set;
    var setterLabel = label + " setter";
    if (expectSetter === undefined || typeof expectSetter === "function") {
      assert.sameValue(originalDesc.set, expectSetter, setterLabel);
    } else {
      var setterName = expectSetter.name;
      if (setterName === undefined) {
        setterName = "set " + (typeof name === "symbol" ? "[" + name.description + "]" : name);
      }
      var setterLength = expectSetter.length !== undefined ? expectSetter.length : 1;
      var setterOptions = { label: setterLabel };
      callabilityVerifier(originalDesc, "set", setterName, setterLength, {}, setterOptions);
    }
  }

  // Every accessor property described in clauses 19 through 28 and in Annex B.2
  // has the attributes { [[Enumerable]]: false, [[Configurable]]: true } unless
  // otherwise specified.
  // https://tc39.es/ecma262/multipage/ecmascript-standard-built-in-objects.html
  var resolvedDesc = { get: originalDesc.get, set: originalDesc.set };
  if (!__hasOwnProperty(desc, "enumerable")) {
    resolvedDesc.enumerable = false;
  } else if (desc.enumerable !== undefined) {
    resolvedDesc.enumerable = desc.enumerable;
  }
  if (!__hasOwnProperty(desc, "configurable")) {
    resolvedDesc.configurable = true;
  } else if (desc.configurable !== undefined) {
    resolvedDesc.configurable = desc.configurable;
  }
  propertyVerifier(obj, name, resolvedDesc, options);
}

/**
 * Deprecated; please use \`verifyProperty\` in new tests.
 */
function verifyEqualTo(obj, name, value) {
  if (!isSameValue(obj[name], value)) {
    throw new Test262Error("Expected obj[" + String(name) + "] to equal " + value +
           ", actually " + obj[name]);
  }
}

/**
 * Deprecated; please use \`verifyProperty\` in new tests.
 */
function verifyWritable(obj, name, verifyProp, value) {
  if (!verifyProp) {
    assert(__getOwnPropertyDescriptor(obj, name).writable,
         "Expected obj[" + String(name) + "] to have writable:true.");
  }
  if (!isWritable(obj, name, verifyProp, value)) {
    throw new Test262Error("Expected obj[" + String(name) + "] to be writable, but was not.");
  }
}

/**
 * Deprecated; please use \`verifyProperty\` in new tests.
 */
function verifyNotWritable(obj, name, verifyProp, value) {
  if (!verifyProp) {
    assert(!__getOwnPropertyDescriptor(obj, name).writable,
         "Expected obj[" + String(name) + "] to have writable:false.");
  }
  if (isWritable(obj, name, verifyProp)) {
    throw new Test262Error("Expected obj[" + String(name) + "] NOT to be writable, but was.");
  }
}

/**
 * Deprecated; please use \`verifyProperty\` in new tests.
 */
function verifyEnumerable(obj, name) {
  assert(__getOwnPropertyDescriptor(obj, name).enumerable,
       "Expected obj[" + String(name) + "] to have enumerable:true.");
  if (!isEnumerable(obj, name)) {
    throw new Test262Error("Expected obj[" + String(name) + "] to be enumerable, but was not.");
  }
}

/**
 * Deprecated; please use \`verifyProperty\` in new tests.
 */
function verifyNotEnumerable(obj, name) {
  assert(!__getOwnPropertyDescriptor(obj, name).enumerable,
       "Expected obj[" + String(name) + "] to have enumerable:false.");
  if (isEnumerable(obj, name)) {
    throw new Test262Error("Expected obj[" + String(name) + "] NOT to be enumerable, but was.");
  }
}

/**
 * Deprecated; please use \`verifyProperty\` in new tests.
 */
function verifyConfigurable(obj, name) {
  assert(__getOwnPropertyDescriptor(obj, name).configurable,
       "Expected obj[" + String(name) + "] to have configurable:true.");
  if (!isConfigurable(obj, name)) {
    throw new Test262Error("Expected obj[" + String(name) + "] to be configurable, but was not.");
  }
}

/**
 * Deprecated; please use \`verifyProperty\` in new tests.
 */
function verifyNotConfigurable(obj, name) {
  assert(!__getOwnPropertyDescriptor(obj, name).configurable,
       "Expected obj[" + String(name) + "] to have configurable:false.");
  if (isConfigurable(obj, name)) {
    throw new Test262Error("Expected obj[" + String(name) + "] NOT to be configurable, but was.");
  }
}

/**
 * Use this function to verify the properties of a primordial object.
 * For non-primordial objects, use verifyProperty.
 * See: https://github.com/tc39/how-we-work/blob/main/terminology.md#primordial
 */
var verifyPrimordialProperty = verifyProperty;

/**
 * Use this function to verify the primordial function-valued properties.
 * For non-primordial functions, use verifyCallableProperty.
 * See: https://github.com/tc39/how-we-work/blob/main/terminology.md#primordial
 *
 * @type {typeof verifyCallableProperty}
 */
function verifyPrimordialCallableProperty(obj, name, functionName, functionLength, desc, options) {
  var resolvedOptions = {
    verifyProperty: options && options.verifyProperty !== undefined
      ? options.verifyProperty
      : verifyPrimordialProperty
  };
  if (options && options.label !== undefined) resolvedOptions.label = options.label;
  if (options && options.restore !== undefined) resolvedOptions.restore = options.restore;

  return verifyCallableProperty(obj, name, functionName, functionLength, desc, resolvedOptions);
}

/**
 * Use this function to verify the primordial accessor properties.
 * For non-primordial functions, use verifyAccessorProperty.
 * See: https://github.com/tc39/how-we-work/blob/main/terminology.md#primordial
 *
 * @type {typeof verifyAccessorProperty}
 */
function verifyPrimordialAccessorProperty(obj, name, desc, options) {
  var resolvedOptions = {
    verifyProperty: options && options.verifyProperty !== undefined
      ? options.verifyProperty
      : verifyPrimordialProperty,
    verifyCallableProperty: options && options.verifyCallableProperty !== undefined
      ? options.verifyCallableProperty
      : verifyPrimordialCallableProperty
  };
  if (options && options.label !== undefined) resolvedOptions.label = options.label;
  if (options && options.restore !== undefined) resolvedOptions.restore = options.restore;

  return verifyAccessorProperty(obj, name, desc, resolvedOptions);
}
// Host globals supplied to the unmodified test262 harness by the js2wasm lane.
// Keep this file plain JavaScript: test262-fyi/data prepends it verbatim before
// harness/assert.js, harness/sta.js, optional includes, and the raw test body.
//
// (#7172) \`print\` shows the string value of its argument (test262 INTERPRETING.md). Handing \`console.log\` the string
// also keeps the library that prints objects out of every test: with it, a test compiles about ten times slower.
var print = function (value) {
  console.log("" + value);
};

var $262 = {
  global: globalThis,
  // (#9722) The object with the [[IsHTMLDDA]] internal slot: a call of it without
  // arguments, or with an empty string, answers null. Where the program reads it,
  // the standalone compiler has the private entry give the slot to the realm's one
  // function, and folds the \`typeof\` (\`src/ir/realm/undefined-emulation-entry.ts\`).
  // A getter: a program that does not read it carries nothing of it. An arrow
  // function has no \`prototype\`, as the object has none.
  get IsHTMLDDA() {
    return typeof __js2wasm_emulates_undefined === "function" ? __js2wasm_emulates_undefined(() => null) : () => null;
  },
  // createRealm's comments stand here, outside its body: a program holds the
  // source text of every function it keeps (Function.prototype.toString).
  //
  // (#4634) A realm must expose error constructors with DISTINCT function
  // identity so the same-realm harness tests (assert-throws-same-realm,
  // asyncHelpers-throwsAsync-same-realm) can observe that a foreign
  // instance does not satisfy \`assert.throws(TypeError, ...)\`. The ctors
  // are minted via an anonymous factory (\`mkerr\`) ON PURPOSE: a function
  // expression literally named \`TypeError\` in this prelude shadows the
  // builtin in the compiler's name-keyed fnctor machinery for EVERY test
  // module (the 2026-08-23 merge_group park, 367 js-host regressions) —
  // never name these after builtins.
  //
  // (#8781) Where the program calls \`$262.createRealm\`, the standalone
  // compiler has the private entry answer a copy of its realm's global
  // object and folds the \`typeof\` (\`src/ir/realm/realm-entry.ts\`). A program
  // that never calls it, like the ordinary host lane, keeps the stand-in:
  // a global that forwards the builtins the cross-realm corpus reads
  // (\`.global.Array\` / \`.global.Proxy\` / \`.global.eval\`) from the real
  // global, and overrides ONLY the error constructors with distinct
  // identities. Copied via \`globalThis.<name>\` member reads — the same
  // read path \`global: globalThis\` used to serve — never bare-identifier
  // value reads, whose standalone lowering differs per builtin.
  //
  // (#6651 U1) The \`Object\` forward was held back after the 2026-08-23
  // PR #4794 merge_group park (js-host \`dynamic-import/assignment-
  // expression/import-meta.js\` lost its TypeError). Lane S1 re-measured
  // 2026-09-26: that row passes WITH the forward on current main, and the
  // 196-row cross-realm bucket changed 0 host statuses. U1 re-checked the
  // row on both lanes before re-adding it.
  createRealm: function () {
    var mkerr = function () {
      return function (msg) {
        this.message = msg;
      };
    };
    var realmGlobal =
      typeof __js2wasm_create_realm === "function"
        ? __js2wasm_create_realm()
        : {
            Array: globalThis.Array,
            ArrayBuffer: globalThis.ArrayBuffer,
            Boolean: globalThis.Boolean,
            DataView: globalThis.DataView,
            Date: globalThis.Date,
            Function: globalThis.Function,
            Iterator: globalThis.Iterator,
            Map: globalThis.Map,
            Math: globalThis.Math,
            Number: globalThis.Number,
            Object: globalThis.Object,
            Promise: globalThis.Promise,
            Proxy: globalThis.Proxy,
            RegExp: globalThis.RegExp,
            Set: globalThis.Set,
            String: globalThis.String,
            Symbol: globalThis.Symbol,
            WeakMap: globalThis.WeakMap,
            WeakSet: globalThis.WeakSet,
            eval: globalThis.eval,
            parseInt: globalThis.parseInt,
            Error: mkerr(),
            TypeError: mkerr(),
            RangeError: mkerr(),
            SyntaxError: mkerr(),
            ReferenceError: mkerr(),
            EvalError: mkerr(),
            URIError: mkerr(),
          };
    var realm = {
      global: realmGlobal,
      IsHTMLDDA: $262.IsHTMLDDA,
      createRealm: $262.createRealm,
      evalScript:
        typeof __js2wasm_create_realm === "function"
          ? function (sourceText) {
              return realmGlobal.eval(sourceText);
            }
          : $262.evalScript,
      gc: $262.gc,
      detachArrayBuffer: $262.detachArrayBuffer,
    };
    return realm;
  },
  evalScript: function (sourceText) {
    try {
      return __js2wasm_global_script_eval(sourceText);
    } catch (error) {
      // The standalone compiler recognizes the private host entry above. The
      // ordinary host lane has no such import, so preserve its native-eval
      // fallback without swallowing a ReferenceError thrown by the script.
      if (
        error instanceof ReferenceError &&
        typeof error.message === "string" &&
        error.message.indexOf("__js2wasm_global_script_eval") !== -1
      ) {
        return eval(sourceText);
      }
      throw error;
    }
  },
  gc: function () {},
  detachArrayBuffer: function (buffer) {
    // The Prepared compiler recognizes the private entry below as DetachArrayBuffer. The legacy pipeline has no such
    // entry: its native ArrayBuffer representation observes the marker as a detached backing store
    // (\`tryCompileStandaloneDetachedWrite\`). \`structuredClone\` must not be named here: every test would then get the
    // part of the web library that defines it (#9703).
    try {
      __js2wasm_detach_array_buffer(buffer);
    } catch (error) {
      if (
        !(error instanceof ReferenceError) ||
        typeof error.message !== "string" ||
        error.message.indexOf("__js2wasm_detach_array_buffer") === -1
      ) {
        throw error;
      }
      buffer.__detached__ = true;
    }
  },
};
// Copyright (C) 2017 Ecma International.  All rights reserved.
// This code is governed by the BSD license found in the LICENSE file.
/*---
description: |
    Collection of assertion functions used throughout test262
defines:
  - assert
  - compareArray
  - formatIdentityFreeValue
  - formatSimpleValue
  - isNegativeZero
  - isPrimitive
---*/


function isNegativeZero(value) {
  return value === 0 && 1 / value === -Infinity;
}

function isPrimitive(value) {
  return !value || (typeof value !== 'object' && typeof value !== 'function');
}

function formatIdentityFreeValue(value) {
  switch (value === null ? 'null' : typeof value) {
    case 'string':
      return typeof JSON !== "undefined" ? JSON.stringify(value) : '"' + value + '"';
    case 'bigint':
      return String(value) + "n";
    case 'number':
      if (isNegativeZero(value)) return '-0';
      // falls through
    case 'boolean':
    case 'undefined':
    case 'null':
      return String(value);
  }
}

function formatSimpleValue(value) {
  var basic = formatIdentityFreeValue(value);
  if (basic) return basic;
  try {
    return String(value);
  } catch (err) {
    if (err.name === 'TypeError') {
      return Object.prototype.toString.call(value);
    }
    throw err;
  }
}

function assert(mustBeTrue, message) {
  if (mustBeTrue === true) {
    return;
  }

  if (message === undefined) {
    message = 'Expected true but got ' + assert._toString(mustBeTrue);
  }
  throw new Test262Error(message);
}

assert._isSameValue = function (a, b) {
  if (a === b) {
    // Handle +/-0 vs. -/+0
    return a !== 0 || 1 / a === 1 / b;
  }

  // Handle NaN vs. NaN
  return a !== a && b !== b;
};

assert.sameValue = function (actual, expected, message) {
  try {
    if (assert._isSameValue(actual, expected)) {
      return;
    }
  } catch (error) {
    throw new Test262Error(message + ' (_isSameValue operation threw) ' + error);
    return;
  }

  if (message === undefined) {
    message = '';
  } else {
    message += ' ';
  }

  message += 'Expected SameValue(«' + assert._toString(actual) + '», «' + assert._toString(expected) + '») to be true';

  throw new Test262Error(message);
};

assert.notSameValue = function (actual, unexpected, message) {
  if (!assert._isSameValue(actual, unexpected)) {
    return;
  }

  if (message === undefined) {
    message = '';
  } else {
    message += ' ';
  }

  message += 'Expected SameValue(«' + assert._toString(actual) + '», «' + assert._toString(unexpected) + '») to be false';

  throw new Test262Error(message);
};

assert.throws = function (expectedErrorConstructor, func, message) {
  var expectedName, actualName;
  if (typeof func !== "function") {
    throw new Test262Error('assert.throws requires two arguments: the error constructor ' +
      'and a function to run');
    return;
  }
  if (message === undefined) {
    message = '';
  } else {
    message += ' ';
  }

  try {
    func();
  } catch (thrown) {
    if (typeof thrown !== 'object' || thrown === null) {
      message += 'Thrown value was not an object!';
      throw new Test262Error(message);
    } else if (thrown.constructor !== expectedErrorConstructor) {
      expectedName = expectedErrorConstructor.name;
      actualName = thrown.constructor.name;
      if (expectedName === actualName) {
        message += 'Expected a ' + expectedName + ' but got a different error constructor with the same name';
      } else {
        message += 'Expected a ' + expectedName + ' but got a ' + actualName;
      }
      throw new Test262Error(message);
    }
    return;
  }

  message += 'Expected a ' + expectedErrorConstructor.name + ' to be thrown but no exception was thrown at all';
  throw new Test262Error(message);
};

assert.compareArray = function (actual, expected, message) {
  message = message === undefined ? '' : message;

  if (typeof message === 'symbol') {
    message = message.toString();
  }

  if (isPrimitive(actual)) {
    assert(false, "Actual argument [" + actual + "] shouldn't be primitive. " + String(message));
  } else if (isPrimitive(expected)) {
    assert(false, "Expected argument [" + expected + "] shouldn't be primitive. " + String(message));
  }
  var result = compareArray(actual, expected);
  if (result) return;

  var format = compareArray.format;
  assert(false, "Actual " + format(actual) + " and expected " + format(expected) + " should have the same contents. " + String(message));
};

function compareArray(a, b) {
  if (b.length !== a.length) {
    return false;
  }
  for (var i = 0; i < a.length; i++) {
    if (!assert._isSameValue(b[i], a[i])) {
      return false;
    }
  }
  return true;
}

compareArray.format = function (arrayLike) {
  return "[" + Array.prototype.map.call(arrayLike, String).join(", ") + "]";
};

assert._formatIdentityFreeValue = formatIdentityFreeValue;

assert._toString = formatSimpleValue;
// Copyright (c) 2012 Ecma International.  All rights reserved.
// This code is governed by the BSD license found in the LICENSE file.
/*---
description: |
    Provides both:

    - An error class to avoid false positives when testing for thrown exceptions
    - A function to explicitly throw an exception using the Test262Error class
defines: [Test262Error, $DONOTEVALUATE]
---*/


function Test262Error(message) {
  if (!(this instanceof Test262Error)) return new Test262Error(message);
  this.message = message || "";
}

Test262Error.prototype.toString = function () {
  return "Test262Error: " + this.message;
};

Test262Error.thrower = function (message) {
  throw new Test262Error(message);
};

function $DONOTEVALUATE() {
  throw "Test262: This statement should not be evaluated.";
}
// Copyright (c) 2012 Ecma International.  All rights reserved.
// This code is governed by the BSD license found in the LICENSE file.

/*---
es5id: 13.2-18-1
description: >
    Function Object has 'prototype' as its own property, it is not
    enumerable and does not invoke the setter defined on
    Function.prototype (Step 18)
includes: [propertyHelper.js]
---*/

try {
    var getFunc = function () {
        return 100;
    };

    var data = "data";
    var setFunc = function (value) {
        data = value;
    };
    Object.defineProperty(Function.prototype, "prototype", {
        get: getFunc,
        set: setFunc,
        configurable: true
    });

    var fun = function () { };

    assert.notSameValue(fun.prototype, 100);
    assert.sameValue(fun.prototype.toString(), "[object Object]");

    verifyProperty(fun, "prototype", {
        writable: true,
        enumerable: false,
        configurable: false,
    });

    assert.sameValue(data, "data");
} finally {
    delete Function.prototype.prototype;
}`,
  "keeps ordinary-function prototype descriptors distinct from arrows": `var ordinary = function () {};
var own = Object.getOwnPropertyDescriptor(ordinary, "prototype");
if (!own || own.value !== ordinary.prototype) throw new Error("missing value");
if (own.writable !== true || own.enumerable !== false || own.configurable !== false) {
  throw new Error("wrong attributes");
}
var arrow = () => 1;
if (Object.getOwnPropertyDescriptor(arrow, "prototype") !== undefined) {
  throw new Error("arrow acquired prototype");
}`,
  "really deletes a configurable Function.prototype expando": `Object.defineProperty(Function.prototype, "prototype", {
  get: function () { return 17; }, configurable: true
});
if (Function.prototype.prototype !== 17) throw new Error("getter missing");
if (!delete Function.prototype.prototype) throw new Error("delete refused");
if (Object.getOwnPropertyDescriptor(Function.prototype, "prototype") !== undefined) {
  throw new Error("descriptor survived delete");
}
if (Function.prototype.prototype !== undefined) throw new Error("value survived delete");`,
  "captures each redeclared with environment in its function expression": `//////////////////////////////////////////////////////////////////////////////
//CHECK#0
if (typeof __func !== "undefined") {
	throw new Test262Error('#0: typeof __func === "undefined". Actual: typeof __func ==='+typeof __func);
}
//
//////////////////////////////////////////////////////////////////////////////

var a = 1, b = "a";

var __obj = {a:2};

with (__obj)
{
    while(1){
        var  __func = function()
        {
            return a;
        };
        break;
    }
}

delete __obj;

//////////////////////////////////////////////////////////////////////////////
//CHECK#1
if (__func() !== 2) {
	throw new Test262Error('#1: __func() === 2. Actual: __func() ==='+__func());
}
//
//////////////////////////////////////////////////////////////////////////////

var __obj = {a:3,b:"b"};

with (__obj)
{
    var __func = function()
    {
        return b;
    }
}

delete __obj;

//////////////////////////////////////////////////////////////////////////////
//CHECK#2
if (__func()!=="b") {
	throw new Test262Error('#2: __func()==="b". Actual: __func()==='+__func());
}
//
//////////////////////////////////////////////////////////////////////////////

with ({a:99,b:"c"})
{
    //////////////////////////////////////////////////////////////////////////////
    //CHECK#3
    if (__func() !== "b") {
    	throw new Test262Error('#3: __func()==="b". Actual: __func()==='+__func());
    }
    //
    //////////////////////////////////////////////////////////////////////////////
}`,
  "residual) `instanceof` follows a late-assigned fnctor's prototype": `var A;
A = function () {};
A.prototype = { shape: "cube" };
var a = new A();
if (!(a instanceof A)) throw new Error("a instanceof A === false");`,
};

describe("#4653 E — the for-in shadow set is written OWN-ONLY (scripts)", () => {
  itCompletesAsNode(SCRIPTS, TEST262_ASSERT);

  // #8896 gap: `this.o = { p: 1, g: function () {} }` in a script with a constructor traps when `o` is read
  it.fails("with(o) in a function reads the object that a script wrote to `this.o`", () =>
    expectScriptCompletes(`function C() { this.m = 1; }
new C();
this.o = { p: 1, g: function () {} };
function read() { with (o) { return p; } }
if (read() !== 1) throw new Error("p");`),
  );
});
