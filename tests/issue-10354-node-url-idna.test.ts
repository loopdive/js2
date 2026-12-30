// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { runOnIrPath } from "./helpers/ir-path-program.js";

it("keeps the IDNA tables with the URL parser", () => {
  const bindings = (id: string, member: string) =>
    shippedFiles(SHIPPED_LIBRARY, new Map([[id, new Set([member])]]), (name) => name === member).bindings.map(
      ({ name }) => name,
    );
  expect(bindings("url", "domainToASCII")).toContain("idna");
  expect(bindings("path", "join")).not.toContain("idna");
  expect(bindings("events", "EventEmitter")).not.toContain("idna");
});

it("runs Node's URL APIs with international hosts in Wasm", { timeout: 1_200_000 }, async () => {
  // Node 24.24 (Ada 4). An invalid ACE label survives in an all-ASCII host but fails in a Unicode host.
  const cases = [
    ["BU\u0308CHER.DE", "xn--bcher-kva.de", "bücher.de"],
    ["ΣΣ", "xn--4xaa", "σσ"],
    ["faß.de", "xn--fa-hia.de", "faß.de"],
    ["1.مثال.إختبار", "1.xn--mgbh0fb.xn--kgbechtv", "1.مثال.إختبار"],
    ["🦄.com", "xn--3s9h.com", "🦄.com"],
    ["例え｡テスト", "xn--r8jz45g.xn--zckzah", "例え.テスト"],
    ["１２７。１", "127.0.0.1", "127.0.0.1"],
    ["%CF%80.gr/path", "xn--1xa.gr", "π.gr"],
    ["xn--a", "xn--a", "xn--a"],
    ["xn--a.é", "", ""],
    ["\u0301e.test", "", ""],
    ["a\u200d.de", "", ""],
    ["xא.de", "", ""],
    ["℀.de", "", ""],
    ["ü＠b.de", "", ""],
  ];
  const program = `import { domainToASCII, domainToUnicode, URL, format, parse } from "node:url";
for (const name of ${JSON.stringify(cases.map(([name]) => name))}) {
  const ascii = domainToASCII(name);
  console.log(ascii + "|" + domainToUnicode(ascii));
}
const url = new URL("https://例え.テスト:8443/path?q=1#frag");
console.log(url.href);
url.hostname = "a\\u200d.example";
console.log(url.hostname);
url.hostname = "españa.es";
console.log(format(url, { unicode: true, fragment: false }));
console.log(format(new URL("custom://FOO.xn--bcher-kva.DE/"), { unicode: true }));
console.log(parse("http://BÜCHER.de/path").hostname);`;
  const { printed, errors } = await runOnIrPath(program);
  expect(errors).toEqual([]);
  expect(printed.trimEnd().split("\n")).toEqual([
    ...cases.map(([, ascii, unicode]) => `${ascii}|${unicode}`),
    "https://xn--r8jz45g.xn--zckzah:8443/path?q=1#frag",
    "xn--r8jz45g.xn--zckzah",
    "https://españa.es:8443/path?q=1",
    "custom://FOO.bücher.DE/",
    "xn--bcher-kva.de",
    expect.stringMatching(/\[DEP0169\] DeprecationWarning: .*url\.parse\(\)/),
    expect.stringContaining("--trace-deprecation"),
  ]);
});
