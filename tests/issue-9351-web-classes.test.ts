// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9351) The classes of the web platform on the IR path. Each program also runs in Node, whose answers are the
// reference; none of them asks for a message, which Node changes between versions.
import { execFile } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

const RUNNER = new URL("./helpers/web-program.mjs", import.meta.url).pathname;

// A program with Request and Response takes about a minute and a half to compile.
vi.setConfig({ testTimeout: 400_000 });

/** Function bodies by what they show. */
type Cases = Record<string, string>;

const program = (cases: Cases): string => `
let answers = "";
let isDone = false;
const errorOf = async (run) => { try { await run(); return "no error"; } catch (error) { return error.name; } };
async function all() {
  ${Object.entries(cases)
    .map(
      ([name, body]) => `try {
    answers += ${JSON.stringify(name)} + ": " + JSON.stringify(await (async () => { ${body} })()) + "\\n";
  } catch (error) { answers += ${JSON.stringify(name)} + " throws " + error.name + "\\n"; }`,
    )
    .join("\n  ")}
  isDone = true;
}
export function start() { all(); return 0; }
export function answer() { return isDone ? answers : ""; }
`;

/** What the compiled program answers. */
function compiled(source: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, JS2WASM_DEFAULT_PATH: undefined, JS2WASM_VALIDATE_PREPARED: "0" };
    const options = ["--max-old-space-size=4096", "--import", "tsx", RUNNER];
    const child = execFile(process.execPath, options, { env }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
    child.stdin!.end(source);
  });
}

async function inNode(source: string): Promise<string> {
  const { start, answer } = new Function(`${source.replace(/^export /gm, "")}; return { start, answer };`)();
  start();
  return vi.waitUntil(answer as () => string, { timeout: 20_000, interval: 5 });
}

async function answersAsNode(cases: Cases): Promise<void> {
  const source = program(cases);
  const expected = await inNode(source);
  expect(expected).not.toContain(" throws ");
  expect((await compiled(source)).split("\n")).toEqual(expected.split("\n"));
}

describe("#9351 the web platform's classes", () => {
  it("URL and URLSearchParams", () =>
    answersAsNode({
      parts: `const url = new URL("HTTPS://user:p%40@EXAMPLE.com:443/a/./b/../c d?q=1&q=é#frag");
        return [url.href, url.origin, url.username, url.password, url.host, url.port, url.pathname, url.search, url.hash];`,
      relative: `return ["../x", "//other/y", "?z", "#w", "", "/r"].map((to) => new URL(to, "http://h:8080/a/b/c?d").href);`,
      hosts: `return ["http://0x7f.1/", "http://[::0:1]/", "http://ex%41mple.com/", "file:///C|/a", "data:x,y"]
        .map((from) => new URL(from).href);`,
      setters: `const url = new URL("http://a.b/c"); url.port = "81"; url.pathname = "x y"; url.search = "k=v"; url.hash = "h";
        url.searchParams.append("n", "a&b"); url.protocol = "https"; url.hostname = "z"; return url.href;`,
      search: `const params = new URLSearchParams("?b=2&a=1&b=3+4&%zz"); params.sort(); params.set("c", "é"); params.delete("%zz");
        return [params.toString(), params.getAll("b"), params.get("none"), params.has("a", "1"), params.size, [...params.keys()]];`,
      question: `const url = new URL("http://a/??q=1"); return [[...url.searchParams], url.href];`,
      escapes: `return [[...new URLSearchParams("a=%C3%A9%zz%E2%82&b=%F0%9F%98%80%")], String(new URLSearchParams({ a: "é😀~*" })), new URL("http://a/é😀%zz").pathname];`,
      badHosts: `return ["http://a\\ufffdb/", "http://a%b/", "http://1.2.3.256/"].map((from) => URL.canParse(from));`,
      errors: `return [await errorOf(() => new URL("a")), await errorOf(() => new URL("http://a b/")), URL.canParse("x:"), URL.canParse("x")];`,
    }));

  it("Headers, events, signals, DOMException and base64", () =>
    answersAsNode({
      headers: `const headers = new Headers([["b", "1"], ["A", " 2 "], ["set-cookie", "x"], ["Set-Cookie", "y"]]); headers.append("B", "3");
        return [[...headers], headers.getSetCookie(), headers.get("a"), headers.get("none"), [...new Headers({ x: "1" }).keys()]];`,
      badHeaders: `return [await errorOf(() => new Headers({ "a b": "c" })), await errorOf(() => new Headers({ a: "\\u20ac" }))];`,
      events: `const log = []; const target = new EventTarget(); const add = () => log.push("a");
        target.addEventListener("x", add); target.addEventListener("x", add); target.addEventListener("x", () => log.push("once"), { once: true });
        target.addEventListener("x", { handleEvent(event) { event.preventDefault(); log.push(event.type, event.target === target); } });
        const first = target.dispatchEvent(new Event("x", { cancelable: true }));
        target.removeEventListener("x", add); target.dispatchEvent(new CustomEvent("x", { detail: 5 }));
        return [log, first];`,
      abort: `const log = []; const controller = new AbortController(); const either = AbortSignal.any([controller.signal, new AbortController().signal]);
        either.addEventListener("abort", (event) => log.push(event.type)); controller.signal.onabort = () => log.push("own");
        controller.abort("why"); controller.abort("again");
        return [log.sort(), either.aborted, either.reason, AbortSignal.abort().reason.name, await errorOf(() => AbortSignal.abort().throwIfAborted())];`,
      timeout: `const signal = AbortSignal.timeout(5); await new Promise((resolve) => { signal.onabort = resolve; }); return signal.reason.name;`,
      handler: `const log = []; const signal = new AbortController(); const note = () => log.push("x"); signal.signal.addEventListener("abort", note);
        signal.signal.onabort = note; signal.signal.onabort = null; signal.abort(); return [log, await errorOf(() => AbortSignal.timeout(-1)), await errorOf(() => AbortSignal.timeout("5"))];`,
      exception: `const error = new DOMException("m", "NotFoundError");
        return [error.name, error.code, error.message, error instanceof Error, DOMException.NOT_FOUND_ERR, String(error)];`,
      base64: `return [btoa("a"), btoa("ab"), btoa("abc\\xff"), atob(" YW Jj/w=="), await errorOf(() => btoa("\\u20ac")), await errorOf(() => atob("a"))];`,
    }));

  it("Request, Response, Blob, FormData and streams, and classes that extend them", () =>
    answersAsNode({
      response: `const response = new Response("hé", { status: 201, headers: { a: "1" } }); const copy = response.clone();
        return [response.status, response.ok, [...response.headers], await response.text(), response.bodyUsed, copy.bodyUsed, await copy.text(),
          await errorOf(() => response.text()), await errorOf(() => new Response("x", { status: 204 }))];`,
      json: `const response = Response.json({ a: [1] }, { status: 404 }); return [response.status, response.headers.get("content-type"), await response.json()];`,
      request: `const request = new Request("http://a.b/c?d", { method: "post", body: "x=1&y=%20z", referrer: "http://r.s",
          headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        const copy = new Request(request.clone(), { headers: { z: "2" } });
        return [request.url, request.method, request.referrer, [...await request.formData()], [...copy.headers], await copy.text(),
          await errorOf(() => new Request("http://a.b/", { body: "q" }))];`,
      blob: `const blob = new Blob(["ab", new Uint8Array([99]), new Blob(["d"])], { type: "A/B" }); const file = new File(["f"], "n", { lastModified: 3 });
        return [blob.size, blob.type, await blob.text(), await blob.slice(1, -1).text(), file.name, file.lastModified, file instanceof Blob];`,
      form: `const form = new FormData(); form.append("a", "1"); form.append("b", new Blob(["xy"], { type: "t/x" })); form.set("a", "é\\nq");
        const back = await new Response(form).formData();
        return [[...back.keys()], back.get("a"), back.get("b").name, back.get("b").type, await back.get("b").text()];`,
      stream: `let next = 0; const stream = new ReadableStream({ pull(controller) { if (next < 3) controller.enqueue(next++); else controller.close(); } });
        const [one, two] = stream.tee(); const seen = []; for await (const value of one) seen.push(value); for await (const value of two) seen.push(value);
        const bytes = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([104, 105])); controller.close(); } });
        return [seen, await new Response(bytes).text()];`,
      used: `const response = new Response("abc"); await response.text(); const { body } = response;
        return [response.bodyUsed, body.locked, await errorOf(() => body.getReader()), await errorOf(() => response.clone())];`,
      reader: `const reader = new ReadableStream().getReader(); const before = reader.closed; reader.releaseLock();
        return [await errorOf(() => before), await errorOf(() => reader.closed), await errorOf(() => reader.read())];`,
      sizes: `const seen = []; for (const size of [() => NaN, () => -1, () => Infinity, () => { throw new SyntaxError("s"); }]) {
          let inner; const stream = new ReadableStream({ start(controller) { inner = controller; } }, { size });
          seen.push(await errorOf(() => inner.enqueue(1)), await errorOf(() => stream.getReader().read())); }
        return [seen, await errorOf(() => new ReadableStream({}, { highWaterMark: NaN })), await errorOf(() => new ReadableStream({}, { highWaterMark: -1 }))];`,
      settings: `const make = (init) => errorOf(() => new Request("http://a.b/", init)); const from = new Request("http://a.b/", { method: "POST", body: "x" });
        const failed = await errorOf(() => new Request(from, { headers: { "a b": "c" } }));
        return [await make({ mode: "navigate" }), await make({ cache: "x" }), await make({ redirect: "x" }), await make({ credentials: "x" }), await make({ referrerPolicy: "x" }),
          await make({ cache: "only-if-cached" }), await make({ mode: "no-cors", method: "PUT" }), await make(5), await make({ method: "POST", body: new ReadableStream() }),
          await make({ mode: "same-origin", cache: "only-if-cached", referrerPolicy: "" }), failed, from.bodyUsed];`,
      immutable: `return [await errorOf(() => Response.redirect("http://a.b/").clone().headers.set("a", "b")), await errorOf(() => Response.error().clone().headers.set("a", "b"))];`,
      mark: `const text = "\ufeffa=\ufeffb"; const type = "application/x-www-form-urlencoded"; const form = await new Response(text, { headers: { "content-type": type } }).formData();
        return [(await new Response(text).text()).length, (await new Blob([text]).text()).length, [...form].flat().map((part) => part.length)];`,
      heirs: `class Mine extends Response { constructor(body) { super(body, { status: 202 }); this.own = 1; } get twice() { return this.status * 2; } }
        class Stop extends DOMException {} class Bus extends EventTarget {}
        const mine = new Mine("b"); return [mine.twice, mine.own, await mine.text(), mine instanceof Response, new Stop("m", "AbortError").code, new Bus() instanceof EventTarget];`,
      digest: `const data = new TextEncoder().encode("abc"); const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
        const key = await crypto.subtle.importKey("raw", data, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
        const mac = await crypto.subtle.sign("HMAC", key, data);
        return [hex(await crypto.subtle.digest("SHA-1", data)), hex(await crypto.subtle.digest("SHA-256", data)), hex(mac), await crypto.subtle.verify("HMAC", key, mac, data)];`,
    }));
});
