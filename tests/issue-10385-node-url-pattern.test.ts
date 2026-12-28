// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { withNodeModules } from "../src/node-library/with-node-modules.js";
import { runOnIrPath } from "./helpers/ir-path-program.js";
import { nodeBindings } from "./helpers/node-bindings.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const { URLPattern: Pattern } = nodeBindings().internalBinding("url_pattern");

it("only includes the matcher when a program asks for it", async () => {
  const bindings = (id: string, member: string) =>
    shippedFiles(SHIPPED_LIBRARY, new Map([[id, new Set([member])]]), (name) => name === member)
      .bindings.map(({ name }) => name)
      .filter((name) => name.startsWith("url_pattern"));
  expect(bindings("url", "URLPattern")).toContain("url_pattern/component");
  expect(bindings("url", "URL")).toEqual([]);
  expect(bindings("url", "URLSearchParams")).toEqual([]);
  expect(bindings("http", "createServer")).toEqual([]);
  const script = { files: { "test.ts": "const URLPattern = 1; console.log(URLPattern);" } };
  expect(await withNodeModules(script, { isForNode: true })).toEqual(script);
  const global = { files: { "test.ts": "new URLPattern().test({});" } };
  expect(await withNodeModules(global)).toEqual(global);
  expect(Object.keys((await withNodeModules(global, { isForNode: true })).files).length).toBeGreaterThan(1);
});

it("reads Node's input dictionary once and preserves user exceptions", () => {
  const accessed: PropertyKey[] = [];
  const input = new Proxy(
    { pathname: "/x", protocol: "https", username: undefined, unknown: "x" },
    {
      get(target, key, receiver) {
        accessed.push(key);
        return Reflect.get(target, key, receiver);
      },
    },
  );
  const result = new Pattern().exec(input);
  expect(accessed).toEqual([
    "baseURL",
    "hash",
    "hostname",
    "password",
    "pathname",
    "port",
    "protocol",
    "search",
    "username",
  ]);
  expect(result.inputs).toEqual([{ pathname: "/x", protocol: "https" }]);
  expect(Object.getPrototypeOf(result)).toBeNull();
  expect(Object.keys(result)).toEqual([
    "hash",
    "hostname",
    "inputs",
    "password",
    "pathname",
    "port",
    "protocol",
    "search",
    "username",
  ]);
  expect(Object.keys(result.pathname)).toEqual(["groups", "input"]);
  const boom = new Error("boom");
  const getter = {
    get pathname() {
      throw boom;
    },
  };
  expect(() => new Pattern(getter)).toThrow(boom);
  expect(() => new Pattern().exec(getter)).toThrow(boom);
  expect(
    () =>
      new Pattern(
        {},
        {
          get ignoreCase() {
            throw boom;
          },
        },
      ),
  ).toThrow(boom);
});

it("distinguishes invalid patterns, argument errors, bad receivers and failed matches", () => {
  expect(() => Pattern()).toThrow(expect.objectContaining({ code: "ERR_CONSTRUCT_CALL_REQUIRED" }));
  for (const arg of [
    "relative",
    { port: "65536" },
    { pathname: "/:a/:a" },
    { pathname: "/((abc))" },
    { pathname: "/:unterminated(" },
  ])
    expect(() => new Pattern(arg)).toThrow(expect.objectContaining({ code: "ERR_INVALID_URL_PATTERN" }));
  expect(() => new Pattern("", 1)).toThrow(expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE" }));
  expect(() => new Pattern().test(0)).toThrow(expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE" }));
  expect(() => new Pattern().exec({}, "https://e.test")).toThrow(
    expect.objectContaining({ code: "ERR_OPERATION_FAILED" }),
  );
  const { exec, test } = new Pattern();
  expect(() => exec({})).toThrow("Illegal invocation");
  expect(() => test({})).toThrow("Illegal invocation");
  expect(() => Object.getOwnPropertyDescriptor(Pattern.prototype, "protocol")!.get!.call({})).toThrow(
    "Illegal invocation",
  );
  expect(new Pattern().exec("not a URL")).toBeNull();
  expect(new Pattern().test("https://e.test", null)).toBe(false);
  expect(new Pattern().test(null)).toBe(true);
});

it("normalizes each component and keeps the original input in the result", () => {
  const raw = {
    protocol: "https:",
    hostname: "EXAMPLE.org",
    port: "443",
    pathname: "/a/../b\\c",
    search: "??x",
    hash: "#foo bar",
  };
  const match = new Pattern().exec(raw);
  expect(match.inputs).toEqual([raw]);
  expect(match.hostname.input).toBe("example.org");
  expect(match.port.input).toBe("");
  expect(match.pathname.input).toBe("/b\\c");
  expect(match.search.input).toBe("x");
  expect(match.hash.input).toBe("foo%20bar");
  expect(new Pattern("data:").pathname).toBe("");
  expect(new Pattern({ protocol: "data", pathname: "/a/../c d" }).pathname).toBe("/c%20d");
  expect(new Pattern({ baseURL: "https://u:s@e.test:8080/a/b?c#d", pathname: "child" }).pathname).toBe("/a/child");
  const ipv6 = new Pattern("http://[\\:\\:1]:80/:name");
  expect(ipv6.exec("http://[::1]/docs").pathname.groups.name).toBe("docs");
});

it("supports Unicode names, optional groups, repetitions and escaped delimiters", () => {
  const path = new Pattern({ pathname: "/:名/:tail*" });
  const one = path.exec({ pathname: "/a" });
  expect(Object.hasOwn(one.pathname.groups, "tail")).toBe(true);
  expect(one.pathname.groups.tail).toBeUndefined();
  expect(path.exec({ pathname: "/a/b/c" }).pathname.groups).toEqual({ 名: "a", tail: "b/c" });
  expect(path.hasRegExpGroups).toBe(false);
  const query = new Pattern("https://e.test/:id\\?q=:term");
  expect(query.exec("https://e.test/t?q=abc").search.groups.term).toBe("abc");
  const own = new Pattern({ pathname: "/:__proto__" }).exec({ pathname: "/x" }).pathname.groups;
  expect(Object.hasOwn(own, "__proto__")).toBe(true);
  expect(own.__proto__).toBe("x");
});

it("uses the same constructor for node:url, globalThis and Node globals in Wasm", { timeout: 1_200_000 }, async () => {
  const source = `import {URLPattern as Named} from "node:url";
console.log(Named === URLPattern, Named === globalThis.URLPattern);
const route = new Named("https://:sub.example.org/docs/:section/:id(\\\\d+)?#*", {ignoreCase:true});
const result = route.exec("HTTPS://DOCS.EXAMPLE.ORG/Docs/Math/42#toc");
console.log(route.hasRegExpGroups, result.hostname.groups.sub, result.pathname.groups.section, result.pathname.groups.id, result.hash.groups[0]);
console.log(route.test("https://a.example.org/docs/Math"), route.test("https://a.example.org/docs/Math/abc"));
const unicode = new Named("https://café.example/:item");
console.log(unicode.hostname, unicode.test("https://xn--caf-dma.example/tea"));
console.log(new Named({hostname:"xn--h78h.com"}).exec("http://🚲.com/").hostname.input);
try { new URLPattern({pathname:"/:id/:id"}); } catch (e) { console.log(e.code); }`;
  const { printed, errors } = await runOnIrPath(source, { platform: "node" });
  expect(errors).toEqual([]);
  expect(printed.trimEnd().split("\n")).toEqual([
    "true true",
    "true docs Math 42 toc",
    "true false",
    "xn--caf-dma.example true",
    "xn--h78h.com",
    "ERR_INVALID_URL_PATTERN",
  ]);
});

it("resolves relative routes in a WASI command as in native Node", { timeout: 1_200_000 }, async () => {
  const { node, wasi } = await runOnWasiAndNode(`import {URLPattern as Named} from "node:url";
const route = new URLPattern("users/:name", "https://u:s@api.test:8080/v1/index");
const hit = route.exec("users/ada", "https://api.test:8080/v1/");
console.log(Named === URLPattern, route.username, route.port, route.pathname, hit.pathname.groups.name);
console.log(route.test("https://api.test/v1/users/ada"));`);
  expect(node.code).toBe(0);
  expect(node.lines).toEqual(["true * 8080 /v1/users/:name ada", "false", ""]);
  expect(wasi.lines).toEqual(node.lines);
  expect(wasi.errors).toBe("");
});
