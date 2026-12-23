// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  "var out='';try{new Function.call()}catch(e){out+=e.name}try{new Function.apply()}catch(e){out+=e.name}",
  "var n=Number.bind(null),b=Boolean.bind(null),s=String.bind(null);var out=String(n('42'))+'|'+b(0)+'|'+s(23);",
  "var out=String(Number.call(null,'3'))+'|'+String(Boolean.apply(null,[0]));",
  "var out=String(Number.bind===Function.prototype.bind)+'|'+String(String.call===Function.prototype.call);",
])(
  "uses inherited function methods on constructors in %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
