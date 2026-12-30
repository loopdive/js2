// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile, linearResult } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

// All the reads go through the same function. The getter changes the chain
// during an earlier read. Check the original receiver and trap count as well.
it("observes the first proxy link during a getter on both backends", async () => {
  const source = `
    var count = 0, parent = {}, child = Object.create(parent);
    var proxy = new Proxy({ key: 7 }, {
      get(t, k, receiver) {
        count++;
        return t[k] + (receiver === child ? 10 : 0);
      }
    });
    function read(o) { return o.key; }
    var trigger = { get key() { Object.setPrototypeOf(parent, proxy); return read(child); } };
    if (read(child) !== undefined || read(proxy) !== 7 || count !== 1) throw "before";
    if (read(trigger) !== 17 || count !== 2) throw "during";
    if (read(child) !== 17 || read(proxy) !== 7 || count !== 4) throw "after";
    Object.setPrototypeOf(parent, null);
    if (read(child) !== undefined || count !== 4) throw "detached";
  `;
  const result = await compile(source, { ...runnerOptions(), besideLinear: true });
  for (const program of [result, linearResult(result)]) {
    expect(program?.errors).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(program!.binary));
    expect(exports.__module_init).toBeTypeOf("function");
    (exports.__module_init as () => void)();
  }
}, 120_000);
