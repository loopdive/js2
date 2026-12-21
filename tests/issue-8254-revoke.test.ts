// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("keeps the active handler when the trap getter revokes its proxy", async () => {
  await agreesWithNode(
    `
    var trace = "";
    var target = { x: 7 };
    var handler = { get get() {
      trace += "G";
      pair.revoke();
      return function(t,k) {
        trace += (this === handler) + ":" + (t === target);
        return t[k];
      };
    }};
    var pair = Proxy.revocable(target, handler);
    var out = "" + pair.proxy.x + ":" + trace;
    try { pair.proxy.x; } catch (e) { out += ":" + (e instanceof TypeError); }
    out += ":" + trace;
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("isolates detached revokers and preserves callable identity through forwarding", async () => {
  await agreesWithNode(
    `
    function F() { return 12; }
    var a = Proxy.revocable(F, {});
    var b = Proxy.revocable(F, {});
    var stop = a.revoke;
    var outer = new Proxy(a.proxy, {});
    var out = "" + outer() + ":" + stop.call(b, 7) + ":" + stop() + ":" + typeof outer;
    try { outer(); } catch (e) { out += ":" + (e instanceof TypeError); }
    try { new outer(); } catch (e) { out += ":" + (e instanceof TypeError); }
    out += ":" + b.proxy();
  `,
    true,
    runnerOptions(),
  );
}, 180000);
