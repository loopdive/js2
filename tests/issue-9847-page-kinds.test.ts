// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9847) What the page's objects say they are, and names that a program gives to some of them only.
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { build, run } from "./helpers/web-page.js";

const PROGRAM = `
// The checker takes this for a declaration of \`document\` as well.
document.title = "start";
export const title = () => document.title;
const { toString } = Object.prototype;
export function kinds() {
  const data = new FormData();
  data.append("a", "1");
  return [data, new URLSearchParams("a=1"), document.createElement("p"), document, window, [], new Date(0)]
    .map((value) => toString.call(value).slice(8, -1)).join();
}
export const tag = () => new FormData()[Symbol.toStringTag];
// \`unsubscribe\` is a method of the page's PushSubscription.
export function given() {
  const { signal } = new AbortController(), { signal: other } = new AbortController();
  const before = typeof signal.unsubscribe;
  signal.unsubscribe = () => "gone";
  return [before, signal.unsubscribe(), typeof other.unsubscribe, String(signal)].join();
}
`;
/** The same with names that the program has only at run time, for which it asks the page through proxies. */
const WITH_NAMES = `${PROGRAM}
export const named = (name) => typeof document.createElement("p")[name];
`;

describe("#9847 what the objects of a page are", () => {
  it.each([
    ["in an element", PROGRAM, undefined],
    ["on a whole page, with names known at run time", WITH_NAMES, new JSDOM("<p></p>")],
  ])("tells them apart %s", { timeout: 240_000 }, async (_name, source, page) => {
    const { api } = run(await build(source, "standalone", { allowJs: true, fileName: "program.js" }), {}, page);
    expect(api.kinds!()).toBe("FormData,URLSearchParams,HTMLParagraphElement,Document,Window,Array,Date");
    expect(api.title!()).toBe("start");
    expect(api.tag!()).toBe("FormData");
    expect(api.given!()).toBe("undefined,gone,undefined,[object AbortSignal]");
    if (page) expect(api.named!("remove")).toBe("function");
  });
});
