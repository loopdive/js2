// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { VALUE_BRIDGE_PREFIX } from "../src/shared/contracts/value-bridge-abi.js";
import { build, run } from "./helpers/web-page.js";

const PROGRAM = `
const first = document.createElement("i");
const second = document.createElement("b");
first.setAttribute("id", "first");
second.setAttribute("id", "second");
const probe = document.createElement("u");
document.body.appendChild(probe);
let saved;
export function remember() { saved = second.hasAttribute; }
export function reenter() { return probe.hasAttribute === saved ? "same" : "different"; }
export function immutable(key) {
  let node;
  Object.prototype.configurable = true;
  try { node = document.createElement("s"); }
  finally { delete Object.prototype.configurable; }
  const descriptor = Object.getOwnPropertyDescriptor(node, key);
  return descriptor.configurable === false && descriptor.writable === false ? "fixed" : "mutable";
}
export function names(key) {
  const read = first[key];
  const same = read === second.getAttribute;
  const rebound = read.call(first, "id");
  const nested = first.getAttribute(second.getAttribute("data-key") || "id");
  return [same, rebound, nested, second.getAttribute("id")].join();
}
export function outer() {
  let reads = 0;
  const wrapper = new Proxy(second, {
    get(target, key, receiver) {
      reads++;
      return Reflect.get(target, key, receiver);
    }
  });
  const result = first.getAttribute.call(wrapper, "id");
  return [result, reads].join();
}
export function differentReceiver() {
  const other = new Proxy(first, { get() { throw new Error("observed"); } });
  try {
    Reflect.get(first, "getAttribute", other).call(other, "id");
  } catch (error) {
    return error.message;
  }
  return "missed";
}
`;

it.each(["standalone", "linear"] as const)(
  "uses the actual receiver of shared page methods on %s",
  async (target) => {
    const { api, window } = run(await build(PROGRAM, target, { fileName: "receivers.js" }));
    try {
      const probe = window.document.querySelector("u")!;
      // The store check inspects the tag descriptor without invoking its getter (#10002).
      // Reenter during that lookup and restore the original prototype before the nested call.
      let calls = 0;
      let getterReads = 0;
      const prototype = Object.getPrototypeOf(probe);
      const holder = Object.create(prototype);
      Object.defineProperty(holder, Symbol.toStringTag, {
        get() {
          getterReads++;
          return "HTMLElement";
        },
      });
      Object.setPrototypeOf(
        probe,
        new Proxy(holder, {
          getOwnPropertyDescriptor(target, key) {
            if (key === Symbol.toStringTag) {
              Object.setPrototypeOf(probe, prototype);
              calls++;
              api.remember!();
            }
            return Reflect.getOwnPropertyDescriptor(target, key);
          },
        }),
      );
      expect(api.reenter!()).toBe("same");
      expect(calls).toBe(1);
      expect(getterReads).toBe(0);
      expect(api.immutable!(`${VALUE_BRIDGE_PREFIX}id`)).toBe("fixed");
      expect(api.names!("getAttribute")).toBe("true,first,first,second");
      expect(api.outer!()).toBe("second,1");
      expect(api.differentReceiver!()).toBe("observed");
    } finally {
      window.close();
    }
  },
  120_000,
);
