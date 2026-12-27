import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createTsLibGlobalPrelude,
  discoverTypeScriptLibNames,
  readTypeScriptLibFiles,
} from "../scripts/build-standalone-cli.mjs";

describe("#1775 standalone CLI bundle support", () => {
  it("discovers and serializes TypeScript lib files for the standalone prelude", () => {
    const dir = mkdtempSync(join(tmpdir(), "js2-standalone-libs-"));
    try {
      writeFileSync(join(dir, "lib.es5.d.ts"), "interface Number {}\n");
      writeFileSync(join(dir, "lib.dom.d.ts"), "interface Document {}\n");
      writeFileSync(join(dir, "README.txt"), "ignored\n");

      const names = discoverTypeScriptLibNames(dir);
      expect(names).toEqual(["lib.dom.d.ts", "lib.es5.d.ts"]);

      const files = readTypeScriptLibFiles({ libDir: dir, names });
      expect(files["lib.es5.d.ts"]).toContain("interface Number");
      expect(files["lib.dom.d.ts"]).toContain("interface Document");

      const prelude = createTsLibGlobalPrelude({ libDir: dir, names });
      expect(prelude).toContain("createRequire");
      expect(prelude).toContain("__filename");
      expect(prelude).toContain("__dirname");
      expect(prelude).toContain("__js2wasmTsLibFiles");
      expect(prelude).toContain("lib.es5.d.ts");
      expect(prelude).toContain("interface Document");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
