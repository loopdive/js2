// #2699 — destructured/named function imports for node:url / node:module /
// node:os route to the `__nodefn__<module>__<fn>` host adapter (eslint imports
// these destructured: `import { pathToFileURL } from "node:url"`).
//
// Before this fix, the destructured form fell through to a generic `env` stub
// and resolved to `undefined`. The namespace form (`os.platform()`) already
// worked via the `__node_os` module route; this covers the destructured form.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { compile } from "../src/index.js";

const require = createRequire(import.meta.url);
const deps = {
  url: require("node:url"),
  module: require("node:module"),
  os: require("node:os"),
};

async function run(src: string) {
  const result = await compile(src, { fileName: "test.ts" });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.binary), result.importObject);
  return { result, instance };
}

describe("#2699 — node:url/module/os destructured-import host-glue", () => {
  it("url.pathToFileURL / fileURLToPath round-trip via the host adapter", async () => {
    const src = `
      import { pathToFileURL, fileURLToPath } from "node:url";
      export function ok(): number {
        const href = pathToFileURL("/tmp/x.js").href;
        const back = fileURLToPath("file:///tmp/x.js");
        return (href === "file:///tmp/x.js" && back === "/tmp/x.js") ? 1 : 0;
      }
    `;
    const { instance } = await run(src);
    expect((instance.exports.ok as () => number)()).toBe(1);
  });

  it("os.platform / os.release return the host values (non-empty strings)", async () => {
    const src = `
      import { platform, release } from "node:os";
      export function plen(): number { return platform().length; }
      export function rlen(): number { return release().length; }
    `;
    const { instance } = await run(src);
    expect((instance.exports.plen as () => number)()).toBeGreaterThan(0);
    expect((instance.exports.rlen as () => number)()).toBeGreaterThan(0);
  });

  it("os.tmpdir returns the host temporary directory", async () => {
    const src = `
      import { tmpdir } from "node:os";
      export function plen(): number { return tmpdir().length; }
    `;
    const { instance } = await run(src);
    expect((instance.exports.plen as () => number)()).toBeGreaterThan(0);
  });

  it("module.createRequire returns a callable", async () => {
    const src = `
      import { createRequire } from "node:module";
      export function isFn(): number {
        return (typeof createRequire("/tmp/x.js")) === "function" ? 1 : 0;
      }
    `;
    const { instance } = await run(src);
    expect((instance.exports.isFn as () => number)()).toBe(1);
  });

  it("namespace form still works (no regression): os.platform()", async () => {
    const src = `
      import * as os from "node:os";
      export function plen(): number { return os.platform().length; }
    `;
    const { instance } = await run(src);
    expect((instance.exports.plen as () => number)()).toBeGreaterThan(0);
  });
});
