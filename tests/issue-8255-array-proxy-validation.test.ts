// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("checks each proxy layer for IsArray without executing any handler traps", async () => {
  await agreesWithNode(
    `
    var trace = "";
    var handler = { get get() { trace += "G"; }, getPrototypeOf: function() { trace += "P"; } };
    var pair = Proxy.revocable([], handler);
    var outer = new Proxy(pair.proxy, handler);
    var fn = Proxy.revocable(function() {}, handler);
    var out = "" + Array.isArray(outer) + ":" + Array.isArray(new Proxy({}, handler));
    out += ":" + Array.isArray(fn.proxy);
    pair.revoke();
    fn.revoke();
    try { Array.isArray(outer); } catch (e) { out += ":" + (e instanceof TypeError); }
    try { Array.isArray(fn.proxy); } catch (e) { out += ":" + (e instanceof TypeError); }
    out += ":" + typeof fn.proxy + ":" + trace;
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("rejects a revoked array receiver before user reads or callbacks", async () => {
  await agreesWithNode(
    `
    var trace = "";
    var pair = Proxy.revocable([1], {get: function() { trace += "G"; }});
    var cb = function() { trace += "C"; };
    pair.revoke();
    var out = "";
    try { Array.prototype.map.call(pair.proxy, cb); } catch (e) { out += e instanceof TypeError; }
    try { Array.prototype.filter.call(pair.proxy, cb); } catch (e) { out += e instanceof TypeError; }
    try { Array.prototype.slice.call(pair.proxy); } catch (e) { out += e instanceof TypeError; }
    try { Array.prototype.concat.call(pair.proxy); } catch (e) { out += e instanceof TypeError; }
    out += ":" + trace;
  `,
    true,
    runnerOptions(),
  );
}, 180000);
it("does not unwrap proxies for ArrayBuffer.isView", async () => {
  await agreesWithNode(
    `
    var view = new Uint8Array(2);
    var pair = Proxy.revocable(view, {});
    var out = "" + ArrayBuffer.isView(view) + ":" + ArrayBuffer.isView(pair.proxy);
    pair.revoke();
    out += ":" + ArrayBuffer.isView(pair.proxy);
  `,
    true,
    runnerOptions(),
  );
}, 180000);
