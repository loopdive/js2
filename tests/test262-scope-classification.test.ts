import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyTest262File } from "../scripts/generate-editions.ts";
import { gatedScope, restScope } from "../scripts/test262-edition-scope.ts";
import { PROPOSAL_FEATURES } from "../scripts/lib/test262-proposals.mjs";
import { classifyTestScope, parseMeta, shouldSkip } from "./test262-runner.js";

describe("test262 scope classification", () => {
  it("treats annexB tests as official but separate scope", () => {
    const source = "/*---\ndescription: annex b test\n---*/\n";
    const meta = parseMeta(source);
    const scope = classifyTestScope(source, meta, "/tmp/test262/test/annexB/language/foo.js");

    expect(scope).toEqual({
      scope: "annex_b",
      official: true,
      reason: "Annex B",
      strict: "both",
    });
  });

  it("treats staging tests as proposals", () => {
    const source = "/*---\ndescription: staging proposal test\n---*/\n";
    const meta = parseMeta(source);
    const scope = classifyTestScope(source, meta, "/tmp/test262/test/staging/decorators/example.js");

    expect(scope.scope).toBe("proposal");
    expect(scope.official).toBe(false);
  });

  it("skips proposal features by default", () => {
    const source = "/*---\nfeatures: [source-phase-imports]\n---*/\n";
    const meta = parseMeta(source);
    const result = shouldSkip(source, meta, "/tmp/test262/test/language/import/example.js");

    expect(result).toEqual({
      skip: true,
      reason: "Proposal excluded from default scope: proposal feature: source phase imports",
    });
  });

  it("agrees with the edition classifier on every proposal feature (#9197)", () => {
    const root = mkdtempSync(join(tmpdir(), "t262-proposals-"));
    try {
      mkdirSync(join(root, "test/built-ins"), { recursive: true });
      for (const feature of PROPOSAL_FEATURES.keys()) {
        const file = `test/built-ins/${feature}.js`;
        const source = `/*---\nesid: sec-x\nfeatures: [${feature}, class, Symbol.toStringTag]\n---*/\n`;
        writeFileSync(join(root, file), source);
        expect(classifyTestScope(source, parseMeta(source), join(root, file), file).official).toBe(false);
        const year = classifyTest262File(root, file);
        expect(gatedScope("gated", 2027).includes(file, year)).toBe(false);
        expect(restScope(2027).includes(file, year)).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lists only features the pinned corpus still calls proposals (#9197)", () => {
    const features = readFileSync(join(import.meta.dirname, "../test262/features.txt"), "utf-8");
    const proposals = features.slice(0, features.indexOf("## Standard language features")).split("\n");
    for (const feature of PROPOSAL_FEATURES.keys()) expect(proposals).toContain(feature);
  });
});
