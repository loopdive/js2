// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const fixtures = {
  ordinary: `
    function write(object, key, value) { "use strict"; object[key] = value; }
    var object = {first: 1, last: 2};
    Object.defineProperty(object, "x", {value: 7, writable: true, enumerable: false, configurable: false});
    var alias = object, exact = {};
    write(alias, "x", -0);
    var d = Object.getOwnPropertyDescriptor(object, "x");
    if (1 / d.value !== -Infinity || !d.writable || d.enumerable || d.configurable) throw 11;
    write(alias, "x", exact);
    if (object.x !== exact || Object.keys(object).length !== 2) throw 12;
    write(alias, "first", 3);
    var keys=Object.keys(alias);
    if (keys[0] !== "first" || keys[1] !== "last" || alias.first !== 3) throw 13;
    write(alias, "x", undefined);
    if (object.x !== undefined) throw 14;
    var readonly = {};
    Object.defineProperty(readonly, "key", {value: 1});
    try { write(readonly, "key", 2); throw 15; } catch (e) { if (!(e instanceof TypeError)) throw e; }
    if (readonly.key !== 1) throw 16;
  `,
  reentrant: `
    function write(object, key, value) { "use strict"; object[key] = value; }
    var state = "", target;
    var parent = { set x(value) { if (this !== target) throw 21; state += "parent;"; this.saved = value; } };
    target = Object.create(parent);
    var alias = target;
    write(alias, "x", 1);
    if (target.saved !== 1 || state !== "parent;") throw 22;
    Object.defineProperty(alias, "x", {value: 2, writable:true, configurable:true});
    write(target, "x", 3);
    if (alias.x !== 3 || state !== "parent;") throw 23;
    Object.defineProperty(target, "x", {configurable:true, set: function(value) {
      if (this !== target) throw 24;
      state += "own;";
      Object.defineProperty(this, "x", {value: value + 1, writable:true, configurable:true});
    }});
    write(alias, "x", 4);
    if (target.x !== 5 || state !== "parent;own;") throw 25;
    write(target, "x", 6);
    if (alias.x !== 6 || state !== "parent;own;") throw 26;
    delete alias.x;
    write(target, "x", 7);
    if (target.saved !== 7 || state !== "parent;own;parent;") throw 27;
  `,
  array: `
    function write(object, key, value) { "use strict"; object[key] = value; }
    var array = [1,2,3], alias = array;
    write(alias, "1", 9);
    if (array[1] !== 9 || array.length !== 3) throw 31;
    write(alias, "length", 1);
    if (array.length !== 1 || array[1] !== undefined || Object.getOwnPropertyDescriptor(array,"2") !== undefined) throw 32;
    write(alias, "5", 8);
    if (array.length !== 6 || array[5] !== 8 || array[4] !== undefined) throw 33;
    Object.defineProperty(array, "length", {writable: false});
    try { write(alias, "6", 7); throw 34; } catch (e) { if (!(e instanceof TypeError)) throw e; }
    if (alias.length !== 6) throw 35;
  `,
};

it.each(Object.entries(fixtures))("runs Prepared own-data assignment %s", async (_label, source) => {
  expect(() => runInNewContext(source)).not.toThrow();
  await yieldToRpc();
  const result = await compile(source, runnerOptions(), undefined, "refuse");
  expect(result.errors).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  const run = instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
  expect(run).not.toThrow();
});
