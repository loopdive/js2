// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9847) A package names other files for a page than for Node in its `browser` field.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { run } from "./helpers/web-page.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const json = (value: unknown): string => JSON.stringify(value);

const FILES = {
  // Files, a file without its extension, an index file, a module in place of another, and what is left out.
  "node_modules/mapped/package.json": json({
    name: "mapped",
    type: "module",
    main: "./node.js",
    browser: {
      "./node.js": "./web.js",
      "./lib/adapter": "./lib/fetch.js",
      "./lib/tools/index.js": "./lib/web-tools.js",
      "./lib/server.js": false,
      http: false,
      net: "./lib/net.js",
      other: "replaced",
    },
  }),
  "node_modules/mapped/node.js": `export const mapped = "node";`,
  "node_modules/mapped/web.js": `
    import adapter from "./lib/adapter.js"; import tools from "./lib/tools/index.js"; import server from "./lib/server.js";
    import http from "http"; import net from "net"; import other from "other";
    export const mapped = ["web", adapter, tools, typeof server, Object.keys(http).length, net, other].join();`,
  "node_modules/mapped/lib/adapter.js": `import https from "https"; export default "http";`,
  "node_modules/mapped/lib/fetch.js": `export default "fetch";`,
  "node_modules/mapped/lib/tools/index.js": `export default "tools";`,
  "node_modules/mapped/lib/web-tools.js": `export default "web tools";`,
  "node_modules/mapped/lib/server.js": `import "https"; export default "server";`,
  "node_modules/mapped/lib/net.js": `export default "own net";`,
  "node_modules/other/package.json": json({ name: "other", main: "index.js" }),
  "node_modules/other/index.js": `module.exports = "other";`,
  "node_modules/replaced/package.json": json({ name: "replaced", main: "index.js" }),
  "node_modules/replaced/index.js": `module.exports = "replaced";`,
  // A text stands for the main file. The files of one format have a package.json of their own.
  "node_modules/texts/package.json": json({ name: "texts", main: "cjs/node", browser: "cjs/web.js" }),
  "node_modules/texts/cjs/package.json": json({ type: "commonjs" }),
  "node_modules/texts/cjs/node.js": `module.exports = require("https");`,
  "node_modules/texts/cjs/web.js": `module.exports = "texts for the web";`,
  // CommonJS, whose `require` of a module left out gives an empty object.
  "node_modules/common/package.json": json({ name: "common", browser: { fs: false, "./a.js": "./b.js" } }),
  "node_modules/common/index.js": `exports.common = [typeof require("fs").readFileSync, require("./a")].join();`,
  "node_modules/common/a.js": `module.exports = "a";`,
  "node_modules/common/b.js": `module.exports = "b";`,
  "main.js": `
    import { mapped } from "mapped"; import texts from "texts"; import { common } from "common";
    export const result = () => [mapped, texts, common].join("|");`,
};

function writeTree(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-9847-")));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

describe("#9847 the browser field of a package", () => {
  it("names the files of a program for a page", { timeout: 240_000 }, async () => {
    const options = { ir: true, target: "standalone", allowJs: true, platform: "web" } as const;
    const result = await compileProject(join(writeTree(FILES), "main.js"), options);
    expect(result.errors).toEqual([]);
    const { api } = run(result);
    expect(api.result!()).toBe("web,fetch,web tools,object,0,own net,replaced|texts for the web|undefined,b");
  });

  it("says nothing to a program for Node", { timeout: 240_000 }, async () => {
    const files = {
      "node_modules/pkg/package.json": json({ name: "pkg", main: "node.js", browser: { "./node.js": "./web.js" } }),
      "node_modules/pkg/node.js": `module.exports = "node";`,
      "node_modules/pkg/web.js": `module.exports = "web";`,
      "main.js": `import pkg from "pkg"; export const result = () => pkg;`,
    };
    const options = { ir: true, target: "standalone", allowJs: true } as const;
    const { api } = run(await compileProject(join(writeTree(files), "main.js"), options));
    expect(api.result!()).toBe("node");
  });
});
