// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("links the generator constructor to the ordinary constructor without naming either global", async () => {
  await agreesWithNode(
    `
    function* g(){ yield 1; }
    function f(){}
    var proto = Object.getPrototypeOf(g);
    var ctor = proto.constructor;
    var out = [ctor === g.constructor, ctor.prototype === proto,
      Object.getPrototypeOf(ctor) === f.constructor, Object.isExtensible(ctor),
      Object.isExtensible(proto), delete proto.constructor, g.constructor === f.constructor].join();
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
