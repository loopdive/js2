import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { classifyTest262File } from "../scripts/generate-editions.ts";
import { gatedScope, restScope, scopePaths } from "../scripts/test262-edition-scope.ts";
import { FOLDER_SCOPES, PROPOSAL_FEATURES } from "../scripts/lib/test262-scopes.mjs";
import { ALL_TEST_CATEGORIES, findCategoryTestFiles } from "./test262-categories.js";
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

  it("counts staging and ECMA-402 apart from the editions, whatever their frontmatter says (#9306)", () => {
    const root = mkdtempSync(join(tmpdir(), "t262-folders-"));
    try {
      const source = "/*---\nes5id: 1.2.3\nfeatures: [class]\n---*/\n";
      for (const [folder, { scope }] of FOLDER_SCOPES) {
        const file = `test/${folder}/example.js`;
        mkdirSync(join(root, "test", folder), { recursive: true });
        writeFileSync(join(root, file), source);
        const info = classifyTestScope(source, parseMeta(source), join(root, file), file);
        expect([info.scope, info.official]).toEqual([scope, false]);
        const year = classifyTest262File(root, file);
        expect(gatedScope("gated", 2027).includes(file, year)).toBe(false);
        expect(scopePaths(root, restScope(2027))).toContain(file);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the full IR measurement leaves out no test of the pinned corpus (#9306)", () => {
    const root = join(import.meta.dirname, "../test262");
    const isTest = (file: string) =>
      file.endsWith(".js") && !file.includes("_FIXTURE") && !file.endsWith(".imports.js");
    const all = (readdirSync(join(root, "test"), { recursive: true }) as string[]).filter(isTest);
    const measured = ALL_TEST_CATEGORIES.flatMap((category) => findCategoryTestFiles(category, root));
    expect(measured.map((file) => relative(join(root, "test"), file)).sort()).toEqual(all.sort());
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
