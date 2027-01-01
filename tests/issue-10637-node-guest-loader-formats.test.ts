// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { embeddedModules } from "../src/node/resolve/guest-data.ts";
import { guestImportEdits } from "../src/node/resolve/guest-imports.ts";
import { parseModule } from "../src/resolve/module-specifiers.ts";

function requests(code: string) {
  const data = new Set<string>();
  const edits = guestImportEdits(parseModule("main.cjs", code), "load", () => false, data);
  expect(edits).toHaveLength(1);
  return data;
}

it("discovers quoted data dependencies without running application code", () => {
  const url = 'data:application/json,"word"';
  const prefix = "data:text/javascript,export {default} from ";
  const suffix = ' with {type:"json"}';
  const source = `const url=${JSON.stringify(url)};
    import(${JSON.stringify(prefix)} + JSON.stringify(url) + ${JSON.stringify(suffix)});`;
  const data = requests(source);
  const parent = prefix + JSON.stringify(url) + suffix;
  expect([...data]).toEqual([parent]);
  const entries = embeddedModules(data, new Set());
  expect([...entries.keys()]).toEqual([parent, url]);
  expect(requests("function wrapper(JSON) {" + source + "}").size).toBe(0);
  expect(requests(source.replace("stringify(url)", 'stringify(url, "custom")')).size).toBe(0);
});

it("defers embedded syntax errors until the corresponding URL is imported", () => {
  const bad = 'data:text/javascript,import "a" assert {type:"json"}';
  const good = "data:text/javascript,export default 1";
  const entries = embeddedModules(new Set([bad, good]), new Set());
  expect(entries.get(bad)?.emit(false)).toBe('{"syntaxError":true}');
  expect(entries.get(good)?.emit(false)).toContain('"default"');
});
