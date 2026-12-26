// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9616) A program that ran out of stack goes on with its next call, so what it was writing must not be left half done.
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { stopAtEachCall, withStoppingCalls } from "./helpers/stopping-calls.js";
import { build, run } from "./helpers/web-page.js";

async function load(source: string) {
  const result = await build(source, "linear", { allowJs: true, fileName: "program.js" });
  return run({ ...result, binary: withStoppingCalls(result.binary!) }, {}, new JSDOM("<p id=x></p>"));
}

describe("#9616 a program that stops at any of its calls", () => {
  it("keeps whole entries in a Map and a Set, and what its variables refer to", async () => {
    // Texts cross with calls of their own, after which the memory of a stopped call is given back.
    const { api, instance } = await load(`
      const map = new Map();
      const set = new Set();
      let last = { text: "t" };
      export function put(name) {
        map.set("k" + name, "v" + name);
        set.add("k" + name);
        last = { text: "t" + name };
        return name;
      }
      export function remove(name) {
        map.delete(name);
        set.delete(name);
        return name;
      }
      export function wrong(filler) {
        let count = last.text.charAt(0) === "t" ? 0 : 1;
        let size = 0;
        for (const [key, value] of map) if (++size && value !== "v" + key.slice(1)) count++;
        for (const key of set) if (++size && key.charAt(0) !== "k") count++;
        return size === map.size + set.size ? count : filler;
      }`);
    const check = () => expect(api.wrong!("sizes")).toBe(0);
    const puts = stopAtEachCall(instance.exports, (round) => api.put!(`${round}`), check);
    const removals = stopAtEachCall(instance.exports, () => api.remove!("k7"), check);
    expect(Math.min(puts, removals)).toBeGreaterThan(20);
  }, 60_000);

  it("still agrees with its page about the texts they know", async () => {
    const { api, instance } = await load(`
      const paragraph = document.querySelector("p");
      export function texts(name) {
        paragraph.setAttribute("a" + name, "one" + name);
        return paragraph.getAttribute("a" + name) + paragraph.id;
      }`);
    const check = (name: string) => expect(api.texts!(name)).toBe(`one${name}x`);
    ["first", "second"].forEach(check);
    const calls = stopAtEachCall(
      instance.exports,
      (round) => api.texts!(`stopped${round}`),
      (round) => [`new${round}`, `other${round}`, `new${round}`].forEach(check),
    );
    expect(calls).toBeGreaterThan(200);
  }, 120_000);
});
