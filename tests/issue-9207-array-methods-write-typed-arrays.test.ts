// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9207) Array.prototype's methods on a TypedArray: each value the program gives them is converted to an element. */
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const PRELUDE = `
  var out = [], array = Array.prototype;
  function failure(f) { try { f(); out.push("no error"); } catch (e) { out.push(e.name); } }
`;
const agrees = (source: string) =>
  agreesWithNode(`${PRELUDE}${source}\nout = out.join(" ");`, true, runnerOptions(), freshRealmOut);

it("fill converts its value at every index it writes", async () => {
  await agrees(`
    var calls = 0, seven = { valueOf: function () { calls++; return 7; } };
    var bytes = new Uint8Array(4);
    array.fill.call(bytes, seven, 1, 3); out.push(bytes.join(), calls);
    array.fill.call(bytes, "5"); out.push(bytes.join());
    array.fill.call(bytes, undefined); out.push(bytes.join());
    array.fill.call(bytes, 300, 0, 1); out.push(bytes.join());
    failure(function () { array.fill.call(bytes, Symbol()); });
  `);
}, 600_000);

it("fill converts to BigInt where the elements are BigInts", async () => {
  await agrees(`
    var big = new BigInt64Array(2);
    failure(function () { array.fill.call(big, 1); });
    array.fill.call(big, "9"); out.push(big.join());
    array.fill.call(big, true, 1); out.push(big.join());
  `);
}, 600_000);

it("a write behind the end of a buffer that the conversion shrank does nothing", async () => {
  await agrees(`
    var buffer = new ArrayBuffer(4, { maxByteLength: 8 }), fixed = new Uint8Array(buffer, 0, 4);
    array.fill.call(fixed, { valueOf: function () { buffer.resize(2); return 3; } }, 1, 2);
    out.push(new Uint8Array(buffer).join(), fixed.length);
  `);
}, 600_000);

it("arrays, proxies and array-likes keep the values as they are", async () => {
  await agrees(`
    var held = new Uint8Array(1), value = { toString: function () { return "v"; } };
    var a = [1, 2, 3];
    a.fill(value, 1); a.push("p", value); a.unshift(null, "u"); a.splice(1, 1, value, "s");
    out.push(a.join(), a[1] === value, held.length);
    var proxy = new Proxy([1, 2], {});
    array.fill.call(proxy, "q"); out.push(proxy[0], proxy[1]);
    var like = { length: 1 };
    array.push.call(like, value); out.push(like[1] === value, like.length);
  `);
}, 600_000);

it("push, unshift and splice convert too, then fail to set the length", async () => {
  await agrees(`
    function change(method, items) {
      var bytes = new Uint8Array([1, 2]);
      failure(function () { array[method].apply(bytes, items); }); out.push(bytes.join());
    }
    change("push", ["7"]); change("splice", [0, 1, "7"]); change("splice", [1, 1, { valueOf: function () { return 8; } }]);
    change("unshift", ["7"]);
    failure(function () { array.fill.call(new Proxy(new Uint8Array(2), {}), "4"); });
  `);
}, 600_000);
