// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9828) A development build puts a program that uses the web platform's classes on one compiled image of them. */
import { setImmediate } from "node:timers/promises";
import { format } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WEB_IMAGE } from "../src/compiler/library-image.js";
import { compile } from "../src/index.js";
import { useLibraryStore } from "../src/ir-option/compiled-library-store.js";
import { buildCompiledImports } from "../src/runtime.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";
import { storedLibrary } from "./helpers/stored-library.js";

const checksItself = preparedValidationEnabled();
const asked: string[] = [];
beforeAll(async () => {
  setPreparedValidation(false);
  const compiled = await storedLibrary(WEB_IMAGE.text, "mjs", { asksHost: true, holds: WEB_IMAGE.holds });
  const read = (text: string) => {
    asked.push(text);
    return compiled;
  };
  useLibraryStore({ read, write: () => expect.unreachable("a build of the library") });
}, 400_000);
afterAll(() => {
  useLibraryStore(undefined);
  setPreparedValidation(checksItself);
});

/** What `source` prints, read anew at each call: some of it comes later. */
function inNode(source: string): () => string {
  const lines: string[] = [];
  new Function("console", source)({ log: (...args: unknown[]) => lines.push(`${format(...args)}\n`) });
  return () => lines.join("");
}

async function onImage(source: string) {
  await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
  const result = await compile(source, { ir: true, fileName: "input.js", target: "standalone" });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  expect(result.errors.filter(({ message }) => message.includes("compiled librar"))).toEqual([]);
  const imports = buildCompiledImports(result, { dateNow: Date.now });
  const module = new WebAssembly.Module(result.binary as BufferSource);
  const instance = await WebAssembly.instantiate(module, imports as unknown as WebAssembly.Imports);
  imports.setInstance!(instance);
  const names = WebAssembly.Module.imports(module).map(({ name }) => name);
  return { printed: () => stdoutOf(instance.exports), names };
}

describe("a program that uses the web platform's classes", { timeout: 240_000 }, () => {
  it.each([
    `const url = new URL("../b?q=1&q=2#h", "https://x.example/a/c"); url.searchParams.append("r", "é");
console.log(url.href, url.searchParams.getAll("q").length, String(new URLSearchParams({ a: "1 2" })));`,
    `const h = new Headers({ "X-A": "1" }); h.append("x-a", "2"); h.set("b", "3");
for (const [name, value] of h) console.log(name, value); console.log([...h.keys()].join());`,
    `const r = new Response(JSON.stringify({ a: [1, 2] }), { status: 201, headers: { "content-type": "application/json" } });
r.json().then((v) => console.log(v.a.length, r.status, r.ok, r.headers.get("Content-Type"), r.bodyUsed));`,
    `const req = new Request("https://x.example/p", { method: "POST", body: "text" });
req.text().then((t) => console.log(req.method, t, new URL(req.url).pathname));`,
    `const c = new AbortController(); c.signal.addEventListener("abort", (e) => console.log(e.type, c.signal.reason.name));
c.abort(); try { c.signal.throwIfAborted(); } catch (e) { console.log(e instanceof DOMException, e.name); }`,
    `new Blob(["ab", new Uint8Array([99])]).text().then((t) => console.log(t, btoa(t), atob("YWJj")));
const f = new FormData(); f.append("k", "v"); console.log(f.get("k"), f.has("x"));`,
    `const from = { d: new Date(5), m: new Map([[1, [2]]]) }; const to = structuredClone(from);
console.log(to.d.getTime(), to.m.get(1)[0], to.m !== from.m); try { structuredClone(() => 1); } catch (e) { console.log(e.name); }`,
    `new ReadableStream({ start(c) { c.enqueue("a"); c.enqueue("b"); c.close(); } }).getReader().read()
  .then(({ value, done }) => console.log(value, done)); queueMicrotask(() => console.log("job"));`,
    `const f = new FormData(); f.append("f", new Blob(["abc"])); console.log(f.get("f").lastModified > 1e12);`,
    `const bytes = crypto.getRandomValues(new Uint8Array(32)); console.log(new Set(bytes).size > 8, crypto.randomUUID().length);
crypto.subtle.digest("SHA-256", new Uint8Array([97])).then((d) => console.log(new Uint8Array(d).subarray(0, 4).join()));`,
    `const name = ["sq", "rt"].join(""); console.log(Math[name](9), new Headers([["a", "b"]]).get("a"));`,
    `setTimeout(() => console.log("late", performance.now() > 0), 5); console.log(new TextDecoder().decode(new TextEncoder().encode("é")));`,
  ])("prints on the image what node prints: %s", async (source) => {
    asked.length = 0;
    const { printed } = await onImage(source);
    expect(asked).toEqual([WEB_IMAGE.text]);
    const expected = inNode(source);
    await vi.waitFor(() => {
      expect(printed().split("\n").length).toBeGreaterThan(source.split("console.log(").length - 1);
      expect(printed()).toBe(expected());
    }, 5_000);
  });

  it.each([
    `const wait = globalThis[["set", "Timeout"].join("")]; console.log(typeof wait, new URL("https://x.example").host);`,
    `/* Response */ console.log("plain");`,
  ])("is on no image where its host could not serve it there, or where it needs none: %s", async (source) => {
    asked.length = 0;
    const result = await compile(source, { ir: true, fileName: "input.js", target: "standalone" });
    expect(result.success).toBe(true);
    expect(asked).toEqual([]);
  });

  it.each([
    [`console.log(new URL("https://x.example").host);`, []],
    [`console.log(new URL("https://x.example").host, Date.now() > 0);`, ["__date_now"]],
    [`console.log(performance.now() >= 0);`, ["__date_now", "__monotonic_now", "__wake_after"]],
    [`console.log(crypto.randomUUID().length);`, ["__date_now", "__monotonic_now", "__wake_after", "__random_bits"]],
  ])("asks its host only for what it needs: %s", async (source, imports) => {
    expect((await onImage(source)).names).toEqual(imports);
  });
});
