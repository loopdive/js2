// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9859) `reachGrowth`, and `--reach`, `--accept-reach` and `--check-reach` on the command line. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reachRequest, runReach } from "../src/reach/command-line.js";
import { type CompileOptions, type PackageReach, packageReach, reachGrowth } from "../src/index.js";

const entry = (of: Partial<PackageReach> = {}): PackageReach => ({
  name: "it",
  version: "1.0.0",
  digest: "a",
  reaches: [],
  unknown: [],
  ...of,
});
const UNKNOWN = [{ what: "runs a text as code", at: "index.js:3", places: 2 }];

describe("#9859 growth", () => {
  const added = (accepted: readonly PackageReach[], now: PackageReach) =>
    reachGrowth(accepted, [now]).flatMap((each) => each.added);

  it("is what the accepted list does not have", () => {
    const before = entry({ reaches: ["network: fetch"] });
    expect(added([before], entry({ digest: "b", reaches: ["network: fetch"] }))).toEqual([]);
    expect(added([before], entry({ digest: "b" }))).toEqual([]);
    expect(added([before], entry({ digest: "b", reaches: ["network: fetch", "files: node:fs"] }))).toEqual([
      "files: node:fs",
    ]);
  });

  it("is a new package only where that reaches something", () => {
    expect(added([], entry())).toEqual([]);
    expect(added([], entry({ reaches: ["files: node:fs"] }))).toEqual(["files: node:fs"]);
    expect(added([], entry({ unknown: UNKNOWN }))).toEqual(["unknown: runs a text as code (index.js:3 and 1 more)"]);
  });

  it("is the first unknown, and after that every change of the code", () => {
    const before = entry({ unknown: UNKNOWN });
    const now = entry({ digest: "b", unknown: UNKNOWN });
    expect(added([entry()], now)).toEqual(["unknown: runs a text as code (index.js:3 and 1 more)"]);
    expect(added([before], before)).toEqual([]);
    expect(added([before], now)).toEqual([expect.stringContaining("its code has changed")]);
    expect(added([before], entry({ digest: "b" }))).toEqual([]);
  });

  it.each(["code: eval", "web page: document", "globals: Deno"] as const)(
    "is every change of the code behind %s, which can lead to anything",
    (reach) => {
      const change = added([entry({ reaches: [reach] })], entry({ reaches: [reach], digest: "b" }));
      expect(change).toEqual([expect.stringContaining("its code has changed")]);
    },
  );
});

describe("#9859 the command line", () => {
  let folder: string;
  const file = (name: string): string => join(folder, name);
  const install = (code: string, version: string): void => {
    writeFileSync(file("node_modules/it/package.json"), JSON.stringify({ name: "it", version, main: "index.js" }));
    writeFileSync(file("node_modules/it/index.js"), code);
  };
  const run = (argument: string, options: CompileOptions = {}) => {
    const request = reachRequest(argument, () => undefined);
    if (typeof request !== "object") throw new Error(String(request));
    return runReach(request, packageReach(file("main.mjs"), options), options);
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "js2-reach-"));
    mkdirSync(file("node_modules/it"), { recursive: true });
    writeFileSync(file("main.mjs"), 'import it from "it"; it();');
    install("module.exports = () => process.env.KEY;", "1.0.0");
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("prints the list", () => {
    expect(run("--reach")).toEqual({ text: "it 1.0.0\n  environment: process.env" });
    install("module.exports = (s) => eval(s);", "1.1.0");
    expect(run("--reach").text).toContain("\n  code: eval\n");
    expect(run("--reach").text).toContain("\n  unknown: runs a text as code (index.js:1)");
    install("module.exports = () => 1;", "1.2.0");
    expect(run("--reach").text).toBe("it 1.2.0: nothing outside itself");
  });

  it("stops a build where an update reaches more than the file says", () => {
    const list = file("reach.json");
    expect(run(`--check-reach=${list}`).refusal).toContain("does not exist");
    expect(run(`--accept-reach=${list}`).text).toContain(`Wrote ${list}`);
    expect(JSON.parse(readFileSync(list, "utf-8"))).toMatchObject({
      format: 1,
      guardKeys: false,
      packages: [{ name: "it", version: "1.0.0", reaches: ["environment: process.env"], unknown: [] }],
    });
    expect(run(`--check-reach=${list}`)).toEqual({ refusal: undefined });
    install("module.exports = () => process.env.OTHER;", "1.0.1");
    expect(run(`--check-reach=${list}`)).toEqual({ refusal: undefined });
    install("module.exports = () => fetch(process.env.KEY);", "1.0.2");
    expect(run(`--check-reach=${list}`).refusal).toContain("  it 1.0.2\n    network: fetch\n");
    run(`--accept-reach=${list}`);
    expect(run(`--check-reach=${list}`)).toEqual({ refusal: undefined });
  });

  it("refuses a file that says nothing about this build", () => {
    const list = file("reach.json");
    run(`--accept-reach=${list}`);
    expect(run(`--check-reach=${list}`, { guardKeys: true }).refusal).toContain(
      "without --guard-keys, which this build uses",
    );
    for (const text of ["{}", "null", '{"format":1,"guardKeys":false,"packages":[{"name":"it"}]}']) {
      writeFileSync(list, text);
      expect(run(`--check-reach=${list}`).refusal).toContain("cannot read");
    }
  });

  it("asks for a file by name", () => {
    expect(reachRequest("--check-reach", () => "reach.json")).toEqual({ action: "check", file: "reach.json" });
    expect(reachRequest("--check-reach", () => "--quiet")).toContain("requires a file");
    expect(reachRequest("--reach=x", () => undefined)).toContain("takes no file");
    expect(reachRequest("--quiet", () => undefined)).toBeUndefined();
  });
});
