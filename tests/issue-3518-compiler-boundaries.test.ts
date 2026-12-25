// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it } from "vitest";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import { classify } from "../scripts/check-compiler-boundaries.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checker = resolve(repository, "scripts/check-compiler-boundaries.mjs");
const roots: string[] = [];
type Policy = Record<string, any>;

function fixture(sources: Record<string, string> = {}) {
  const root = mkdtempSync(resolve(tmpdir(), "js2-boundaries-"));
  roots.push(root);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(resolve(root, path)), { recursive: true });
    writeFileSync(resolve(root, path), text);
  };
  const files = {
    "src/foundation/value.ts": "export type Value = number; export const value = 1;",
    "src/frontend/parser.ts": 'import type { Value } from "../foundation/value.js"; export type Parsed = Value;',
    ...sources,
  };
  for (const [path, text] of Object.entries(files)) put(path, text);
  put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        baseUrl: ".",
        paths: { "@front/*": ["src/frontend/*"] },
      },
      include: ["src/**/*"],
    }),
  );
  const policy: Policy = {
    schema: "compiler-boundaries-v1",
    sourceRoot: "src",
    tsconfig: "tsconfig.json",
    moduleExtensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    layers: [
      {
        id: "foundation",
        status: "active",
        roots: ["src/foundation"],
        required: true,
        entries: ["src/foundation/value.ts"],
        minModules: 1,
      },
      {
        id: "frontend-ts",
        status: "active",
        roots: ["src/frontend"],
        required: true,
        entries: ["src/frontend/parser.ts"],
        minModules: 1,
      },
    ],
    allowedEdges: { foundation: ["foundation"], "frontend-ts": ["frontend-ts", "foundation"] },
    files: Object.keys(files).map((path) => ({
      path,
      state: "clean",
      layer: path.startsWith("src/foundation/") ? "foundation" : "frontend-ts",
    })),
    nonModules: [],
    externalPackages: [],
    activationHistory: [],
    moves: [],
    evidence: [],
  };
  const run = (mode = "complete", save = true, base?: string, inheritedGit: Record<string, string> = {}) => {
    if (save) put("policy.json", JSON.stringify(policy));
    const result = spawnSync(
      process.execPath,
      [
        "--max-old-space-size=2048",
        checker,
        "--root",
        root,
        "--config",
        "policy.json",
        "--mode",
        mode,
        "--json",
        ...(base ? ["--base", base] : []),
      ],
      { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, env: { ...process.env, ...inheritedGit } },
    );
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    return { exit: result.status, report: JSON.parse(result.stdout), stderr: result.stderr };
  };
  return { root, policy, put, run };
}
afterEach(async () => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  // Synchronous checker subprocesses must not starve worker result acknowledgments
  // for the entire control population. Keep every assertion and timeout unchanged.
  await setImmediate();
});
const codes = (result: ReturnType<ReturnType<typeof fixture>["run"]>) =>
  result.report.errors.map((error: { code: string }) => error.code);

it("records exactly the existing frontend debt affected by contracts-only activation", () => {
  const policy = JSON.parse(readFileSync(resolve(repository, "scripts/compiler-boundaries.json"), "utf8"));
  const changed = [
    ...[
      "binder",
      "builtin-shadow",
      "dts-entrypoint-seeds",
      "index",
      "inhouse-globals",
      "inhouse-oracle",
      "language-service",
      "multi-file-paths",
      "oracle-backend",
      "oracle-declaration-snapshot",
      "oracle",
      "ts5-trace",
      "type-mapper",
      "usage-inference",
    ].map((name) => `src/checker/${name}.ts`),
    "src/ir/planning-sites.ts",
    "src/ir/prepared-program/program-logical-types.ts",
    "src/ir/prepared-program/program-native-async-source.ts",
  ];
  expect(changed).toHaveLength(17);
  for (const path of changed)
    expect(classify(policy, path)).toMatchObject({
      state: "unmigrated",
      layer: "mixed-needs-split",
      destination: "frontend-ts",
      owner: "3518-coordinator",
    });
  for (const path of ["src/checker/divergence-classifier.ts", "src/checker/node-capability-map.ts", "src/ts-api.ts"])
    expect(classify(policy, path)).toEqual({
      path,
      state: "unmigrated",
      layer: "frontend-ts",
    });
  // (#7833) The checker-only export-signature classifier joined the clean frontend-ts roots.
  expect(policy.layers.find((row: { id: string }) => row.id === "frontend-ts")).toEqual({
    id: "frontend-ts",
    status: "active",
    roots: [
      "src/frontend/builtins/contracts.ts",
      "src/frontend/builtins/prepare-string-output.ts",
      "src/frontend/typescript.ts",
      "src/frontend/function-export-signature.ts",
    ],
    required: true,
    entries: [
      "src/frontend/builtins/contracts.ts",
      "src/frontend/builtins/prepare-string-output.ts",
      "src/frontend/typescript.ts",
      "src/frontend/function-export-signature.ts",
    ],
    minModules: 3,
  });
});

for (const debtLayer of ["frontend-ts", "mixed-needs-split"]) {
  it.each(["type", "value"])(`formatter contracts cannot import ${debtLayer} debt via %s`, (form) => {
    const f = fixture();
    const path = "src/frontend/builtins/contracts.ts";
    f.put(path, "export type Contract = number;");
    f.policy.files.push({ path, state: "clean", layer: "frontend-ts" });
    const debt = f.policy.files.find((row: { path: string }) => row.path === "src/frontend/parser.ts");
    debt.state = "unmigrated";
    debt.layer = debtLayer;
    f.put(debt.path, "export type Parsed = number; export const parsed = 1;");
    // Remove the old fixture's clean-entry obligation, not a production rule.
    const front = f.policy.layers.find((row: { id: string }) => row.id === "frontend-ts");
    front.entries = [path];
    front.roots = [path];
    if (debtLayer === "mixed-needs-split") {
      debt.owner = "fixture-owner";
      debt.destination = "frontend-ts";
      debt.nextBoundary = "Separate this fixture's explicit migration debt before frontend admission.";
      f.policy.layers.push({
        id: debtLayer,
        status: "planned",
        roots: [debt.path],
        required: true,
        entries: [debt.path],
        minModules: 1,
      });
      f.policy.allowedEdges[debtLayer] = [];
    }
    const baseline = f.run("inventory");
    expect(baseline.exit, JSON.stringify(baseline.report)).toBe(0);
    f.put(
      path,
      form === "type" ? 'export type { Parsed } from "../parser.js";' : 'export { parsed } from "../parser.js";',
    );
    const result = f.run("inventory");
    expect(result.exit).toBe(1);
    expect(codes(result)).toContain("forbidden-clean-edge");
  });
}

it("keeps formatter support contracts and the canonical type factory mandatory", () => {
  const policy = JSON.parse(readFileSync(resolve(repository, "scripts/compiler-boundaries.json"), "utf8"));
  for (const [layerId, paths] of [
    ["ir-core", ["src/ir/core/type-references.ts"]],
    [
      "backend-wasmgc",
      [
        "src/backend/wasmgc/program/native-number-format.ts",
        "src/backend/wasmgc/resources/native-number-ryu.ts",
        "src/backend/wasmgc/resources/native-number-format.ts",
        "src/backend/wasmgc/resources/native-delay-combinator.ts",
      ],
    ],
    [
      "native-runtime",
      [
        "src/runtime/wasmgc/values/number-ryu-tables.ts",
        "src/runtime/wasmgc/values/number-ryu-bodies.ts",
        "src/runtime/wasmgc/values/number-ryu-digits.ts",
        "src/runtime/wasmgc/values/number-ryu-to-buffer.ts",
        "src/runtime/wasmgc/values/number-ryu-signatures.ts",
        "src/runtime/wasmgc/values/number-format-bodies.ts",
        "src/runtime/wasmgc/values/number-format-radix-bodies.ts",
        "src/runtime/wasmgc/values/string-concat-bodies.ts",
        "src/runtime/wasmgc/values/stdout-bodies.ts",
        "src/runtime/wasmgc/promise/delay-combinator-layouts.ts",
      ],
    ],
    [
      "ir-program",
      [
        "src/ir/program/runtime-support.ts",
        "src/ir/program/formatter-support.ts",
        "src/ir/program/native-number-format-requirements.ts",
      ],
    ],
  ] as const) {
    const layer = policy.layers.find((item: { id: string }) => item.id === layerId);
    expect(layer).toMatchObject({ status: "active", required: true });
    expect(layer.entries).toEqual(expect.arrayContaining(paths));
    expect(layer.minModules).toBeGreaterThanOrEqual(
      layerId === "backend-wasmgc" ? 15 : layerId === "native-runtime" ? 32 : 18,
    );
    if (layerId === "ir-program") expect(layer.minModules).toBeGreaterThanOrEqual(19);
    for (const path of paths) {
      expect(classify(policy, path)).toEqual({
        path,
        state: "clean",
        layer: layerId,
      });
      expect(
        policy.activationHistory.some(
          (entry: { layer: string; entries: string[] }) => entry.layer === layerId && entry.entries.includes(path),
        ),
      ).toBe(true);
      expect(readFileSync(resolve(repository, path), "utf8").length).toBeGreaterThan(0);
    }
  }
  expect(policy.allowedEdges["ir-core"]).toEqual(["ir-core", "foundation", "wasm-model"]);
  expect(policy.allowedEdges["ir-program"]).not.toContain("frontend-ts");
  expect(policy.allowedEdges["ir-program"]).not.toContain("mixed-needs-split");
});

for (const [layerId, path] of [
  ["backend-wasmgc", "src/backend/wasmgc/resources/native-delay-combinator.ts"],
  ["frontend-ts", "src/frontend/builtins/contracts.ts"],
  ["ir-core", "src/ir/core/type-references.ts"],
  ["ir-program", "src/ir/program/runtime-support.ts"],
  ["ir-program", "src/ir/program/formatter-support.ts"],
  ["ir-program", "src/ir/program/native-number-format-requirements.ts"],
  ["backend-wasmgc", "src/backend/wasmgc/program/native-number-format.ts"],
  ["backend-wasmgc", "src/backend/wasmgc/resources/native-number-ryu.ts"],
  ["backend-wasmgc", "src/backend/wasmgc/resources/native-number-format.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/number-ryu-tables.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/number-ryu-bodies.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/number-ryu-digits.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/number-ryu-to-buffer.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/number-ryu-signatures.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/number-format-bodies.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/number-format-radix-bodies.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/string-concat-bodies.ts"],
  ["native-runtime", "src/runtime/wasmgc/values/stdout-bodies.ts"],
  ["native-runtime", "src/runtime/wasmgc/promise/delay-combinator-layouts.ts"],
] as const) {
  it.each(["delete", "demote", "type-import", "value-import"] as const)(
    `formatter boundary ${path} rejects %s after its positive control`,
    (mutation) => {
      const f = fixture();
      const source = "export type Contract = number; export const present = 1;";
      f.put(path, source);
      f.policy.files.push({ path, state: "clean", layer: layerId });
      const existing = f.policy.layers.find((layer: { id: string }) => layer.id === layerId);
      if (existing) {
        existing.entries.push(path);
        existing.minModules++;
      } else {
        f.policy.layers.push({
          id: layerId,
          status: "active",
          roots: [path],
          required: true,
          entries: [path],
          minModules: 1,
        });
        f.policy.allowedEdges[layerId] = [layerId, "foundation"];
      }
      f.policy.activationHistory.push({ layer: layerId, entries: [path], minModules: 1 });
      f.put("src/legacy.ts", "export type Legacy = number; export const legacy = 1;");
      f.policy.layers.push({
        id: "legacy-wasmgc",
        status: "active",
        roots: ["src/legacy.ts"],
        required: true,
        entries: ["src/legacy.ts"],
        minModules: 1,
      });
      f.policy.allowedEdges["legacy-wasmgc"] = ["legacy-wasmgc"];
      f.policy.files.push({ path: "src/legacy.ts", state: "clean", layer: "legacy-wasmgc" });
      expect(f.run().exit).toBe(0);
      if (mutation === "delete") rmSync(resolve(f.root, path));
      if (mutation === "demote")
        f.policy.files.find((file: { path: string }) => file.path === path).state = "unmigrated";
      const legacyImport = "../".repeat(path.split("/").length - 2) + "legacy.js";
      if (mutation === "type-import")
        f.put(path, source + `\nimport type { Legacy } from "${legacyImport}"; export type Hidden = Legacy;`);
      if (mutation === "value-import") f.put(path, source + `\nexport { legacy } from "${legacyImport}";`);
      const result = f.run();
      expect(result.exit).not.toBe(0);
      if (mutation.endsWith("import")) expect(codes(result)).toContain("forbidden-clean-edge");
    },
  );
}

// Synthetic history exists only in temporary fixture repositories. Writing Git
// objects avoids requiring signing credentials or executing project commit hooks
// to model the historical policies that the detector must read.
function history(f: ReturnType<typeof fixture>) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const git = (args: string[], input?: string) =>
    execFileSync("git", ["-C", f.root, ...args], { env, encoding: "utf8", input }).trim();
  git(["init", "-q"]);
  let parent: string | undefined;
  return (policyText: string | null = JSON.stringify(f.policy)) => {
    if (policyText !== null) {
      f.put("policy.json", policyText);
      git(["add", "policy.json"]);
    }
    const tree = git(["write-tree"]);
    const commit = git(
      ["hash-object", "-t", "commit", "-w", "--stdin"],
      `tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author Thomas Tränkler <git@thomas.traenkler.com> 1788800000 +0000\ncommitter Thomas Tränkler <git@thomas.traenkler.com> 1788800000 +0000\n\nBoundary history test fixture\n\nCo-authored-by: Codex <codex@openai.com>\nModel: Codex GPT-6 Astra Low\n`,
    );
    git(["update-ref", "HEAD", commit]);
    parent = commit;
    return commit;
  };
}

describe("#3518 real compiler boundary detector", () => {
  it("visits a nonempty clean graph, real roots and .js-to-.ts type edges", () => {
    const { run } = fixture();
    const result = run();
    expect(result.exit).toBe(0);
    expect(result.report.architectureComplete).toBe(true);
    expect(result.report.counts.total).toBe(2);
    expect(result.report.resolvedEdgeCount).toBe(1);
    expect(result.report.edges[0]).toMatchObject({ to: "src/foundation/value.ts", typeOnly: true });
    expect(result.report.activatedRoots.every((root: any) => root.visitedEntries.length > 0 && root.modules > 0)).toBe(
      true,
    );
    expect(result.report.policyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.report.dirtyContentFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ['import { parser } from "../frontend/parser.js";', "import", false],
    ['import type { Parsed } from "../frontend/parser.js";', "import", true],
    ['type T = import("../frontend/parser.js").Parsed;', "import-type", true],
    ['export type { Parsed } from "../frontend/parser.js";', "export-from", true],
    ['import "../frontend/parser.js";', "side-effect-import", false],
    ['import type { Parsed } from "@front/parser";', "import", true],
    ['const x = import("../frontend/parser.js");', "dynamic-import", false],
    ['const x = require("../frontend/parser.js");', "require", false],
    ['import x = require("../frontend/parser.js");', "import-equals", false],
  ])("rejects real forbidden syntax: %s", (source, syntax, typeOnly) => {
    const result = fixture({ "src/foundation/value.ts": source }).run();
    expect(result.exit).not.toBe(0);
    expect(result.report.forbiddenEdges).toContainEqual(
      expect.objectContaining({ from: "src/foundation/value.ts", to: "src/frontend/parser.ts", syntax, typeOnly }),
    );
  });

  it("follows a type-only frontend edge through an export-star barrel", () => {
    const result = fixture({
      "src/foundation/value.ts": 'export * from "./barrel.js";',
      "src/foundation/barrel.ts": 'export type { Parsed } from "../frontend/parser.js";',
    }).run();
    expect(result.exit).not.toBe(0);
    expect(result.report.transitiveViolations).toContainEqual(
      expect.objectContaining({
        path: ["src/foundation/value.ts", "src/foundation/barrel.ts", "src/frontend/parser.ts"],
      }),
    );
    expect(
      result.report.forbiddenEdges.some((edge: any) => edge.from === "src/foundation/barrel.ts" && edge.typeOnly),
    ).toBe(true);
  });

  it.each(["import(name)", "require(name)"])(
    "reports nonliteral %s as unknown, with unmigrated debt distinct from clean failure",
    (expression) => {
      const f = fixture({ "src/foundation/value.ts": `const name = 'x'; ${expression};` });
      const clean = f.run("inventory");
      expect(clean.exit).not.toBe(0);
      expect(codes(clean)).toContain("unknown-clean-edge");
      f.policy.layers.forEach((layer: any) => {
        layer.status = "planned";
      });
      f.policy.files.forEach((entry: any) => {
        entry.state = "unmigrated";
      });
      const debt = f.run("inventory");
      expect(debt.exit).toBe(0);
      expect(debt.report.graphComplete).toBe(false);
      expect(debt.report.unknownEdges).toHaveLength(1);
      expect(debt.report.architectureComplete).toBe(false);
      expect(f.run().exit).not.toBe(0);
    },
  );

  it("handles extensionless directory imports and declarations", () => {
    const result = fixture({
      "src/frontend/parser.ts": 'import type { Value } from "../foundation/directory"; export type Parsed = Value;',
      "src/foundation/directory/index.d.ts": "export type Value = number;",
    }).run();
    expect(result.exit).toBe(0);
    expect(result.report.edges[0].to).toBe("src/foundation/directory/index.d.ts");
    expect(result.report.counts.total).toBe(3);
  });

  it("uses package exports and enforces external type packages by layer", () => {
    const f = fixture({ "src/foundation/value.ts": 'import type { X } from "fixture-parser/api";' });
    f.put(
      "node_modules/fixture-parser/package.json",
      JSON.stringify({ name: "fixture-parser", version: "1.0.0", exports: { "./api": { types: "./api.d.ts" } } }),
    );
    f.put("node_modules/fixture-parser/api.d.ts", "export type X = number;");
    f.policy.externalPackages = [{ name: "fixture-parser", layers: ["frontend-ts"] }];
    const result = f.run();
    expect(result.report.unresolvedEdges).toHaveLength(0);
    expect(result.report.edges).toContainEqual(expect.objectContaining({ external: "fixture-parser", typeOnly: true }));
    expect(codes(result)).toContain("forbidden-clean-edge");
    f.policy.externalPackages[0].layers.push("foundation");
    expect(f.run().exit).toBe(0);
  });

  it("does not permit parser packages in foundations even through an external allow rule", () => {
    const f = fixture({ "src/foundation/value.ts": 'import type { X } from "typescript";' });
    f.put(
      "node_modules/typescript/package.json",
      JSON.stringify({ name: "typescript", version: "1.0.0", types: "index.d.ts" }),
    );
    f.put("node_modules/typescript/index.d.ts", "export type X = number;");
    f.policy.externalPackages = [{ name: "typescript", layers: ["foundation"] }];
    expect(f.run().report.forbiddenEdges).toContainEqual(
      expect.objectContaining({ reason: "parser/checker packages are frontend-only, including types" }),
    );
  });

  it("requires explicit built-in policy and exposes missing external resolution", () => {
    const f = fixture({ "src/frontend/parser.ts": 'import "node:fs";' });
    expect(codes(f.run())).toContain("unclassified-external");
    f.policy.externalPackages = [{ name: "node:*", layers: ["frontend-ts"] }];
    expect(f.run().exit).toBe(0);
    f.put("src/frontend/parser.ts", 'import "package-that-does-not-exist";');
    expect(codes(f.run())).toContain("unresolved-module");
  });

  it("resolves import and require against their distinct package export conditions", () => {
    const f = fixture({
      "src/frontend/parser.ts": 'import type { X } from "conditional"; const x = require("conditional");',
    });
    f.put(
      "node_modules/conditional/package.json",
      JSON.stringify({
        name: "conditional",
        version: "1.0.0",
        exports: { ".": { import: "./import.d.ts", require: "./require.d.ts" } },
      }),
    );
    f.put("node_modules/conditional/import.d.ts", "export type X = number;");
    f.put("node_modules/conditional/require.d.ts", "export type X = string;");
    f.policy.externalPackages = [{ name: "conditional", layers: ["frontend-ts"] }];
    const result = f.run();
    expect(result.exit).toBe(0);
    expect(result.report.edges.map((edge: any) => edge.resolvedPath)).toEqual([
      "node_modules/conditional/import.d.ts",
      "node_modules/conditional/require.d.ts",
    ]);
  });

  it("reports a concrete external parser path through a type barrel", () => {
    const f = fixture({
      "src/foundation/value.ts": 'export * from "./barrel.js";',
      "src/foundation/barrel.ts": 'export type { X } from "typescript";',
    });
    f.put(
      "node_modules/typescript/package.json",
      JSON.stringify({ name: "typescript", version: "1.0.0", types: "index.d.ts" }),
    );
    f.put("node_modules/typescript/index.d.ts", "export type X = number;");
    f.policy.externalPackages = [{ name: "typescript", layers: ["frontend-ts"] }];
    const result = f.run();
    expect(result.report.transitiveViolations).toContainEqual(
      expect.objectContaining({
        path: ["src/foundation/value.ts", "src/foundation/barrel.ts", "typescript"],
        typeOnly: true,
      }),
    );
  });

  it("keeps the ts-api wrapper frontend-only even when its current concern label is ambiguous", () => {
    const f = fixture({
      "src/foundation/value.ts": 'import type { X } from "./ts-api.js";',
      "src/foundation/ts-api.ts": "export type X = number;",
    });
    f.policy.frontendWrapper = "src/foundation/ts-api.ts";
    const result = f.run();
    expect(result.exit).not.toBe(0);
    expect(result.report.forbiddenEdges).toContainEqual(
      expect.objectContaining({ reason: "frontend wrapper is frontend-only, including types", typeOnly: true }),
    );
  });

  it("visits every supported JS/TS variant including declaration modules", () => {
    const sources = Object.fromEntries(
      ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "d.ts", "d.mts", "d.cts"].map((extension) => [
        `src/foundation/variant.${extension}`,
        "export {}; ",
      ]),
    );
    const result = fixture(sources).run();
    expect(result.exit).toBe(0);
    expect(result.report.counts.total).toBe(13);
  });

  it("does not treat a relative escape into node_modules as an allowed package import", () => {
    const f = fixture({ "src/foundation/value.ts": 'import "../../node_modules/example/index.js";' });
    f.put("node_modules/example/index.ts", "export {}; ");
    f.policy.externalPackages = [{ name: "example", layers: ["foundation"] }];
    expect(codes(f.run())).toContain("source-path-escape");
  });

  it("allows exact JSON metadata policy without allowing implementation escapes", () => {
    const f = fixture({ "src/frontend/parser.ts": 'const metadata = require("../../package.json");' });
    f.put("package.json", '{"name":"fixture"}');
    f.policy.externalAssets = [{ path: "package.json", layers: ["frontend-ts"], reason: "Version metadata." }];
    const before = f.run();
    expect(before.exit).toBe(0);
    expect(before.report.edges[0].asset).toBe("package.json");
    f.put("package.json", '{"name":"changed"}');
    expect(f.run().report.dirtyContentFingerprint).not.toBe(before.report.dirtyContentFingerprint);
    f.policy.externalAssets[0].path = "outside.ts";
    expect(codes(f.run())).toContain("external-asset-policy");
  });

  it("rejects relative source escapes", () => {
    const f = fixture({ "src/foundation/value.ts": 'import "../../outside.js";' });
    f.put("outside.ts", "export const outside = 1;");
    expect(codes(f.run())).toContain("source-path-escape");
  });

  it.each(["missing-module", "missing-config", "missing-src", "extra", "duplicate", "stale"])(
    "fails closed for %s",
    (kind) => {
      const f = fixture();
      let save = true;
      const expected: Record<string, string> = {
        "missing-module": "unresolved-module",
        "missing-config": "missing-or-invalid-policy",
        "missing-src": "unreadable-source",
        extra: "unclassified-module",
        duplicate: "duplicate-classification",
        stale: "stale-classification",
      };
      if (kind === "missing-module") f.put("src/foundation/value.ts", 'import "./missing.js";');
      if (kind === "missing-config") save = false;
      if (kind === "missing-src") rmSync(resolve(f.root, "src"), { recursive: true });
      if (kind === "extra") f.put("src/foundation/unclassified.ts", "export {};");
      if (kind === "duplicate") f.policy.files.push({ ...f.policy.files[0] });
      if (kind === "stale")
        f.policy.files.push({ path: "src/foundation/stale.ts", layer: "foundation", state: "clean" });
      const result = f.run("inventory", save);
      expect(result.exit).not.toBe(0);
      expect(codes(result)).toContain(expected[kind]);
      // #6418: the reason must reach stderr, or a CI job log shows only the
      // exit code and an auto-park citing this gate is undiagnosable.
      expect(result.stderr).toContain(expected[kind]);
      if (kind === "extra") {
        expect(result.stderr).toContain("invalid-inventory");
        expect(result.stderr).toContain("src/foundation/unclassified.ts");
      }
    },
  );

  it("classifies a file without a row by the rule of its nearest folder (#9285)", () => {
    const f = fixture({ "src/frontend/debt/old.ts": "export {};", "src/frontend/debt/deep/new.ts": "export {};" });
    const debt = { state: "unmigrated", layer: "mixed-needs-split", owner: "1", nextBoundary: "split" };
    f.policy.layers[1].roots = ["src/frontend/parser.ts"];
    f.policy.layers.push({ id: "mixed-needs-split", status: "debt", roots: [] });
    f.policy.allowedEdges["mixed-needs-split"] = [];
    f.policy.files = f.policy.files.filter(({ path }: { path: string }) => path === "src/foundation/value.ts");
    f.policy.folders = [
      { path: "src/frontend", state: "clean", layer: "frontend-ts" },
      { path: "src/frontend/debt", ...debt, destination: "frontend-ts" },
    ];
    const layerOf = (report: any) => Object.fromEntries(report.modules.map((row: any) => [row.path, row.layer]));
    const inherited = f.run("inventory");
    expect(inherited.exit).toBe(0);
    expect(layerOf(inherited.report)).toEqual({
      "src/foundation/value.ts": "foundation",
      "src/frontend/debt/deep/new.ts": "mixed-needs-split",
      "src/frontend/debt/old.ts": "mixed-needs-split",
      "src/frontend/parser.ts": "frontend-ts",
    });

    // A row of its own wins over the folder's rule.
    f.policy.files.push({ path: "src/frontend/debt/old.ts", ...debt, destination: "foundation" });
    const old = f.run("inventory").report.modules.find((row: any) => row.path === "src/frontend/debt/old.ts");
    expect(old.destination).toBe("foundation");
  });

  it.each([
    ["unclassified-module", "src/other/new.ts", { path: "src/frontend", state: "clean", layer: "frontend-ts" }],
    ["stale-classification", undefined, { path: "src/gone", state: "clean", layer: "frontend-ts" }],
    ["invalid-classification", undefined, { path: "src/frontend", state: "clean", layer: "nowhere" }],
    ["mixed-owner-required", undefined, { path: "src/frontend", state: "unmigrated", layer: "mixed-needs-split" }],
    ["clean-outside-active-layer", "src/other/new.ts", { path: "src/other", state: "clean", layer: "frontend-ts" }],
  ])("a folder rule keeps the check %s (#9285)", (code, extra, rule) => {
    const f = fixture(extra ? { [extra]: "export {};" } : {});
    f.policy.layers.push({ id: "mixed-needs-split", status: "debt", roots: [] });
    f.policy.files = f.policy.files.filter(({ path }: { path: string }) => path !== extra);
    f.policy.folders = [rule];
    expect(codes(f.run("inventory"))).toContain(code);
  });

  it("stays silent on stderr when the inventory is valid (#6418)", () => {
    const f = fixture();
    const result = f.run("inventory");
    expect(result.exit).toBe(0);
    // Anti-vacuity control: a passing run adds no noise, and stdout is still
    // the pure JSON report the artifact upload and these tests parse.
    expect(result.stderr).toBe("");
    expect(result.report.status).not.toBe("checker-error");
  });

  it("reports a controlled unreadable file even under privileged runners", () => {
    const f = fixture();
    const path = resolve(f.root, "src/foundation/value.ts");
    chmodSync(path, 0);
    try {
      const result = f.run();
      expect(codes(result)).toContain("unreadable-input");
      expect(result.report.errors.some((error: any) => error.detail.includes("no read permission bits"))).toBe(true);
      expect(result.exit).not.toBe(0);
    } finally {
      chmodSync(path, 0o644);
    }
  });

  it("resolves symlinks to their forbidden source layer", () => {
    const f = fixture({ "src/foundation/link.ts": "", "src/foundation/value.ts": 'import "./link.js";' });
    rmSync(resolve(f.root, "src/foundation/link.ts"));
    symlinkSync("../frontend/parser.ts", resolve(f.root, "src/foundation/link.ts"));
    const result = f.run();
    expect(result.exit).not.toBe(0);
    expect(result.report.forbiddenEdges).toContainEqual(expect.objectContaining({ to: "src/frontend/parser.ts" }));
    expect(result.report.counts.total).toBe(3);
  });

  it("reports planned empty layers as pending and fails the default check", () => {
    const f = fixture();
    f.policy.layers.push({
      id: "backend",
      status: "planned",
      roots: ["src/backend"],
      entries: ["src/backend/program.ts"],
      minModules: 1,
      required: true,
    });
    f.policy.allowedEdges.backend = [];
    const result = f.run("inventory");
    expect(result.exit).toBe(0);
    expect(result.report.status).toBe("inventory-valid-architecture-incomplete");
    expect(result.report.plannedEmptyLayers).toContainEqual(expect.objectContaining({ layer: "backend", empty: true }));
    expect(f.run().exit).not.toBe(0);
  });

  it("cannot shrink an activated root by deleting its source and classification", () => {
    const f = fixture();
    rmSync(resolve(f.root, "src/foundation/value.ts"));
    f.policy.files.shift();
    expect(codes(f.run("inventory"))).toContain("missing-activated-root");
  });

  it("cannot demote activation recorded in policy history", () => {
    const f = fixture();
    f.policy.activationHistory = [{ layer: "foundation", entries: ["src/foundation/value.ts"], minModules: 1 }];
    f.policy.layers[0].status = "planned";
    f.policy.files[0].state = "unmigrated";
    expect(codes(f.run())).toContain("activation-demoted");
  });

  it("lets an activated entry leave only for its new home in the same layer", () => {
    const f = fixture();
    const commit = history(f);
    const base = commit();
    const [{ path, ...row }] = f.policy.files;
    const home = "src/foundation/moved.ts";
    renameSync(resolve(f.root, path), resolve(f.root, home));
    f.policy.files[0] = { path: home, ...row };
    f.policy.layers[0].entries = f.policy.layers[0].entries.map((entry: string) => (entry === path ? home : entry));
    expect(codes(f.run("inventory", true, base))).toContain("activation-demoted");
    f.policy.moves = [{ from: path, to: home }];
    expect(codes(f.run("inventory", true, base))).not.toContain("activation-demoted");
    f.policy.moves = [{ from: path, to: "src/foundation/other.ts" }];
    expect(codes(f.run("inventory", true, base))).toContain("activation-demoted");
  });

  it("lets an activated entry disappear only when a removal names it and its issue", () => {
    const f = fixture();
    const gone = "src/foundation/gone.ts";
    const { path, ...classification } = f.policy.files[0];
    writeFileSync(resolve(f.root, gone), "export {};\n");
    f.policy.files.push({ path: gone, ...classification });
    f.policy.layers[0].entries.push(gone);
    f.policy.activationHistory = [{ layer: "foundation", entries: [path, gone], minModules: 1 }];
    const base = history(f)();
    const failures = () => codes(f.run("inventory", true, base));
    f.policy.removals = [{ path: gone, issue: 9284 }];
    expect(failures()).toContain("removal-still-present");
    rmSync(resolve(f.root, gone));
    f.policy.files.pop();
    f.policy.layers[0].entries.pop();
    expect(f.run("inventory", true, base).exit).toBe(0);
    const row = { path: gone, issue: 9284 };
    for (const removals of [[{ path: gone }], [{ ...row, issue: 0 }], [row, row], [{ ...row, path: "../gone.ts" }]]) {
      f.policy.removals = removals;
      expect(failures()).toContain("invalid-removal");
    }
    f.policy.removals = {};
    expect(failures()).toContain("policy-shape");
    f.policy.removals = [];
    expect(failures()).toContain("activation-demoted");
  });

  it("rejects committed demotion and erased history against an independently pinned base", () => {
    const f = fixture();
    f.policy.activationHistory = [{ layer: "foundation", entries: ["src/foundation/value.ts"], minModules: 1 }];
    const commit = history(f);
    const base = commit();
    f.policy.activationHistory = [];
    f.policy.layers.forEach((layer: any) => {
      layer.status = "planned";
    });
    f.policy.files.forEach((entry: any) => {
      entry.state = "unmigrated";
    });
    const head = commit();
    expect(f.run("inventory").exit).toBe(0); // HEAD alone cannot attest to the prior activation.
    const result = f.run("inventory", true, "HEAD^1");
    expect(result.exit).not.toBe(0);
    expect(codes(result)).toContain("activation-demoted");
    expect(result.report.sourceRevision).toBe(head);
    expect(result.report.comparisonBase).toMatchObject({ requested: "HEAD^1", revision: base, policyPresent: true });
  });

  it("rejects committed removal of held evidence against the earlier policy", () => {
    const f = fixture();
    f.policy.evidence = JSON.parse(
      readFileSync(resolve(repository, "scripts/compiler-boundaries.json"), "utf8"),
    ).evidence;
    const commit = history(f);
    const base = commit();
    f.policy.evidence = [];
    commit();
    const result = f.run("inventory", true, base);
    expect(result.exit).not.toBe(0);
    expect(codes(result)).toContain("evidence-denominator-changed");
    expect(result.report.comparisonBase.policyHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("distinguishes a verified initial introduction from an unreadable or missing base", () => {
    const f = fixture();
    const commit = history(f);
    const emptyBase = commit(null);
    const introduction = f.run("inventory", true, emptyBase);
    expect(introduction.exit).toBe(0);
    expect(introduction.report.comparisonBase).toMatchObject({ revision: emptyBase, policyPresent: false });
    const missing = f.run("inventory", true, "nonexistent-boundary-base");
    expect(missing.exit).not.toBe(0);
    expect(codes(missing)).toContain("comparison-base");
    const corruptBase = commit("{invalid historical policy");
    const corrupt = f.run("inventory", true, corruptBase);
    expect(corrupt.exit).not.toBe(0);
    expect(codes(corrupt)).toContain("previous-policy");
    expect(corrupt.report.comparisonBase.policyPresent).toBe(true);
  });

  it("ignores inherited GIT_DIR, worktree and index when reading fixture provenance", () => {
    const target = fixture();
    const targetHead = history(target)();
    const decoy = fixture();
    decoy.policy.description = "A different temporary repository, never the real project.";
    const decoyHead = history(decoy)();
    expect(decoyHead).not.toBe(targetHead);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
    execFileSync("git", ["-C", decoy.root, "add", "src"], { env });
    const decoyIndex = resolve(decoy.root, ".git/index");
    const before = readFileSync(decoyIndex);
    const result = target.run("inventory", true, "HEAD", {
      GIT_DIR: resolve(decoy.root, ".git"),
      GIT_WORK_TREE: decoy.root,
      GIT_INDEX_FILE: decoyIndex,
    });
    expect(result.exit).toBe(0);
    expect(result.report.sourceRevision).toBe(targetHead);
    expect(result.report.comparisonBase.revision).toBe(targetHead);
    expect(result.report.counts).toMatchObject({ tracked: 0, untracked: 2 });
    expect(readFileSync(decoyIndex).equals(before)).toBe(true);
  });

  it("tracks current source including untracked modules and fingerprints dirty content", () => {
    const f = fixture();
    // Hook subprocesses can inherit GIT_DIR/GIT_INDEX_FILE from the real repo.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
    execFileSync("git", ["init", "-q", f.root], { env });
    execFileSync("git", ["-C", f.root, "add", "src/foundation/value.ts"], { env });
    const before = f.run();
    expect(before.report.counts).toMatchObject({ tracked: 1, untracked: 1 });
    f.put("src/foundation/value.ts", "export type Value = string;");
    expect(f.run().report.dirtyContentFingerprint).not.toBe(before.report.dirtyContentFingerprint);
  });

  it("requires explicit nonmodule rationale and never excludes declarations", () => {
    const f = fixture();
    f.put("src/README.md", "documentation");
    expect(codes(f.run())).toContain("unclassified-nonmodule");
    f.policy.nonModules.push({ path: "src/README.md", reason: "Documentation only." });
    expect(f.run().report.counts.excludedNonModules).toBe(1);
    f.policy.nonModules.push({ path: "src/foundation/value.ts", reason: "Attempted exclusion" });
    expect(codes(f.run())).toContain("module-exclusion");
  });

  it("preserves all ten held B findings across moves, dummy callers and removed exports", () => {
    const manifest = JSON.parse(readFileSync(resolve(repository, "scripts/compiler-boundaries.json"), "utf8"));
    expect(manifest.evidence[0].expectedCount).toBe(10);
    expect(manifest.evidence[0].symbols).toHaveLength(10);
    expect(manifest.evidence[0].symbols.filter((symbol: any) => symbol.symbol === "sameType")).toHaveLength(2);
    const f = fixture();
    f.policy.evidence = structuredClone(manifest.evidence);
    f.policy.moves = structuredClone(manifest.moves);
    const absent = f.run("inventory");
    expect(absent.exit).toBe(0);
    expect(absent.report.evidence[0]).toMatchObject({ accounted: 10, resolved: 0 });
    expect(absent.report.evidence[0].symbols.every((symbol: any) => symbol.status === "external-unbound")).toBe(true);
    const heldOriginalPaths = [...new Set<string>(manifest.evidence[0].symbols.map((item: any) => item.originalPath))];
    const expectedHeldTargets: Record<string, string> = {
      "src/codegen/prepared-async-frame-engine.ts": "src/runtime/wasmgc/async/prepared-async-frame-engine.ts",
      "src/codegen/prepared-async-frame-adapter.ts": "src/backend/wasmgc/async/prepared-async-frame-adapter.ts",
    };
    expect([...heldOriginalPaths].sort()).toEqual(Object.keys(expectedHeldTargets).sort());
    const engine = "src/codegen/prepared-async-frame-engine.ts";
    const heldMoves = heldOriginalPaths.map((originalPath) => {
      const matches = manifest.moves.filter((move: any) => move.from === originalPath);
      expect(matches).toHaveLength(1);
      expect(matches[0].to).toBe(expectedHeldTargets[originalPath]);
      return matches[0];
    });
    // #7873 carried five engine symbols on to the frame dispatch with a `symbols` move; the rest stay at the targets.
    const dispatch = "src/runtime/wasmgc/frame/prepared-frame-dispatch.ts";
    const carried = ["get", "set", "constant", "physicalIndex", "sameType"];
    const homes = new Map<string, string[]>([[dispatch, carried]]);
    for (const move of heldMoves) {
      const held = manifest.evidence[0].symbols.filter((item: any) => item.originalPath === move.from);
      const stays = held.filter((item: any) => move.from !== engine || !carried.includes(item.symbol));
      homes.set(
        move.to,
        stays.map((item: any) => item.symbol),
      );
    }
    for (const [home, symbols] of homes) {
      f.put(home, symbols.map((symbol) => `function ${symbol}() { return 1; }`).join("\n") + "\nsameType();");
      f.policy.files.push({ path: home, layer: "frontend-ts", state: "unmigrated" });
    }
    const moved = f.run("inventory");
    expect(moved.exit).toBe(0);
    expect(moved.report.evidence[0]).toMatchObject({ accounted: 10, resolved: 0 });
    expect(moved.report.evidence[0].symbols.every((symbol: any) => symbol.status === "bound-unresolved")).toBe(true);
    const carriedRows = moved.report.evidence[0].symbols.filter(
      (item: any) => item.originalPath === engine && carried.includes(item.symbol),
    );
    expect(carriedRows.map((item: any) => item.presentPaths)).toEqual(carried.map(() => [dispatch]));
    expect(f.run().exit).not.toBe(0);
    f.put(dispatch, "export {};");
    expect(codes(f.run("inventory"))).toContain("evidence-symbol-missing");
    f.put(dispatch, carried.map((symbol) => `function ${symbol}() { return 1; }`).join("\n") + "\nsameType();");
    expect(f.run("inventory").exit).toBe(0);
    const engineMove = heldMoves.find((move: any) => move.from === engine);
    expect(engineMove).toBeDefined();
    f.put(engineMove.to, "export {};");
    expect(codes(f.run("inventory"))).toContain("evidence-symbol-missing");
    f.policy.evidence[0].status = "resolved";
    expect(codes(f.run("inventory"))).toContain("evidence-policy");
  });

  describe("held evidence across a move chain (#7873)", () => {
    type Move = [string, string, string[]?];
    const chained = (moves: Move[]) => {
      const f = fixture();
      f.policy.evidence = [
        {
          id: "chain",
          scope: "external-held-checkpoint",
          status: "unresolved",
          sourceRevision: "0000000",
          expectedCount: 1,
          symbols: [{ originalPath: "src/frontend/a.ts", symbol: "helper" }],
        },
      ];
      f.policy.moves = moves.map(([from, to, symbols]) => ({ from, to, ...(symbols ? { symbols } : {}) }));
      f.put("src/frontend/b.ts", "export {};");
      f.put("src/frontend/c.ts", "export function helper() { return 1; }");
      for (const path of ["src/frontend/b.ts", "src/frontend/c.ts"])
        f.policy.files.push({ path, layer: "frontend-ts", state: "clean" });
      return f;
    };
    const chain: Move[] = [
      ["src/frontend/a.ts", "src/frontend/b.ts"],
      ["src/frontend/b.ts", "src/frontend/c.ts"],
    ];

    it("binds a symbol at the end of A -> B -> C", () => {
      const result = chained(chain).run("inventory");
      expect(result.exit).toBe(0);
      expect(result.report.evidence[0].symbols[0]).toMatchObject({
        mappedPaths: ["src/frontend/a.ts", "src/frontend/b.ts", "src/frontend/c.ts"],
        presentPaths: ["src/frontend/c.ts"],
        status: "bound-unresolved",
      });
    });

    it("reports a symbol deleted at the end of the chain", () => {
      const f = chained(chain);
      f.put("src/frontend/c.ts", "export {};");
      expect(codes(f.run("inventory"))).toContain("evidence-symbol-missing");
    });

    it("fails on a move cycle instead of stopping", () => {
      const result = chained([...chain, ["src/frontend/c.ts", "src/frontend/a.ts"]]).run("inventory");
      expect(result.exit).not.toBe(0);
      expect(codes(result)).toContain("move-cycle");
    });

    /** a.ts -> m1.ts -> ... -> c.ts in exactly `count` moves. */
    const hops = (count: number): Move[] => {
      const paths = [
        "src/frontend/a.ts",
        ...Array.from({ length: count - 1 }, (_, i) => `src/frontend/m${i + 1}.ts`),
        "src/frontend/c.ts",
      ];
      return paths.slice(1).map((to, i) => [paths[i]!, to]);
    };

    it("follows exactly eight moves", () => {
      const result = chained(hops(8)).run("inventory");
      expect(result.exit).toBe(0);
      expect(result.report.evidence[0].symbols[0]).toMatchObject({
        presentPaths: ["src/frontend/c.ts"],
        status: "bound-unresolved",
      });
    });

    it("fails on nine moves", () => {
      const result = chained(hops(9)).run("inventory");
      expect(result.exit).not.toBe(0);
      expect(codes(result)).toContain("move-chain-too-long");
    });

    it("carries only a move's listed symbols", () => {
      const f = chained([["src/frontend/a.ts", "src/frontend/c.ts", ["helper"]]]);
      f.put("src/frontend/a.ts", "export {};");
      f.policy.files.push({ path: "src/frontend/a.ts", layer: "frontend-ts", state: "clean" });
      const listed = f.run("inventory");
      expect(listed.exit).toBe(0);
      expect(listed.report.evidence[0].symbols[0]).toMatchObject({ presentPaths: ["src/frontend/c.ts"] });
      // Deleted at the origin, not carried by the move: the same-named declaration at its target does not count.
      f.policy.moves[0].symbols = ["other"];
      expect(codes(f.run("inventory"))).toContain("evidence-symbol-missing");
    });

    it.each([
      ["an empty list", []],
      ["an object", {}],
      ["a string", "helper"],
    ])("rejects %s as a move's symbols", (_, symbols) => {
      const f = chained([]);
      f.policy.moves = [{ from: "src/frontend/a.ts", to: "src/frontend/c.ts", symbols }];
      const result = f.run("inventory");
      expect(result.exit).toBe(1);
      expect(codes(result)).toContain("invalid-move");
    });

    it("counts a carried symbol only at the end of its chain", () => {
      const f = chained([chain[0]!, ["src/frontend/b.ts", "src/frontend/c.ts", ["helper"]]]);
      f.put("src/frontend/c.ts", "export {};");
      // A same-named binding earlier in the chain must not stand in for the moved declaration.
      f.put("src/frontend/b.ts", "export function zz() { const helper = 1; return helper; }");
      expect(codes(f.run("inventory"))).toContain("evidence-symbol-missing");
    });
  });
});
