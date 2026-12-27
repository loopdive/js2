// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9969) An installed polyfill must not split an ES import and a require of the same builtin.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { resolveProject } from "../src/project-resolution.js";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project(source: string, web = false) {
  const root = mkdtempSync(join(tmpdir(), "js2-builtin-"));
  roots.push(root);
  const files = {
    "package.json": JSON.stringify({ name: "app", type: "module", browser: { events: "./browser.js" } }),
    "app.js": source,
    "browser.js": "export class EventEmitter {}",
    "local/events.js": "export default 7;",
    "node_modules/events/package.json": JSON.stringify({ name: "events", main: "./index.js" }),
    "node_modules/events/index.js": "module.exports = function Polyfill() {}; module.exports.once = () => {};",
    "node_modules/events/sub.js": "module.exports = 3;",
    "node_modules/path/index.js": "module.exports = 4;",
  };
  for (const [name, text] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const { program, failures } = resolveProject(join(root, "app.js"), {
    ir: true,
    target: "standalone",
    allowJs: true,
    ...(web ? { platform: "web" as const } : {}),
  });
  expect(failures).toEqual([]);
  const { files: linked, resolutions } = joinNodeModules(program);
  return { linked, edges: resolutions?.[program.entry] };
}

it("links bare imports, re-exports and node: imports to the shipped module despite a package on disk", () => {
  const { linked, edges } = project(`
    import { EventEmitter } from "events";
    export { once } from "node:events";
    export { join } from "path";
    export const make = () => new EventEmitter();
  `);
  expect(edges?.events).toBe(moduleFile("events"));
  expect(edges?.["node|events"]).toBe(edges?.events);
  expect(edges?.path).toBe(moduleFile("path"));
  expect(linked[moduleFile("events")]).toContain("nodeModule.EventEmitter;");
  expect(linked[moduleFile("events")]).toContain("nodeModule.once;");
  expect(Object.keys(linked).some((file) => file.includes("node_modules"))).toBe(false);
});

it("keeps a require rewritten as an ES import on the builtin as well", () => {
  const { linked, edges } = project(`
    import { EventEmitter } from "events";
    const events = require("events");
    export const same = EventEmitter === events.EventEmitter;
  `);
  expect(edges?.events).toBe(moduleFile("events"));
  expect(edges?.["node|events"]).toBe(edges?.events);
  expect(Object.keys(linked).some((file) => file.includes("node_modules"))).toBe(false);
});

it("leaves relative files and non-builtin package subpaths alone", () => {
  const { edges } = project(
    'import local from "./local/events.js"; import sub from "events/sub.js"; export { local, sub };',
  );
  expect(edges?.["./local/events.js"]).toBe("./local/events.js");
  expect(edges?.["events/sub.js"]).toContain("node_modules/events/sub.js");
});

it("keeps an explicit browser replacement ahead of a builtin for a page", () => {
  const { linked, edges } = project('export { EventEmitter } from "events";', true);
  expect(edges?.events).toBe("./browser.js");
  expect(linked[moduleFile("events")]).toBeUndefined();
});
