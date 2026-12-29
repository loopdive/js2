// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { buildCapabilityRequirements, validatePlatformCapabilityRequirements } from "../src/capability-registry.js";
import { validateJavaScriptAdapterManifest } from "../src/adapter-manifest.js";
import { buildHostImportInventory } from "../src/host-import-policy.js";
import { compile, compileMulti, type ImportDescriptor } from "../src/index.js";
import { createEmptyModule, type ValType, type WasmModule } from "../src/ir/types.js";
import { buildCompiledAdapterImports, buildCompiledImports } from "../src/runtime.js";

const CLOCK_DESCRIPTOR: ImportDescriptor = Object.freeze({
  module: "env",
  name: "__date_now",
  kind: "func",
  intent: Object.freeze({ type: "date_now" }),
});

function moduleWithClockImport(params: ValType[] = [], results: ValType[] = [{ kind: "f64" }]): WasmModule {
  const module = createEmptyModule();
  module.types.push({ kind: "func", params, results });
  const imported: WasmModule["imports"][number] = {
    module: "env",
    name: "__date_now",
    desc: { kind: "func", typeIdx: 0 },
  };
  module.imports.push(imported);
  module.platformCapabilityImportProvenance!.set(
    imported,
    Object.freeze({ capabilityId: "clock", providerId: "embedder" }),
  );
  return module;
}

function clockRequirement(module: WasmModule, environment: "none") {
  const inventory = buildHostImportInventory(module);
  const requirements = buildCapabilityRequirements(module, inventory, environment);
  expect(requirements).toHaveLength(1);
  return requirements[0]!;
}

describe("#4577 standalone clock capability", () => {
  it("selects the exact clock@1 embedder manifest for environment none", () => {
    const module = moduleWithClockImport();
    const inventory = buildHostImportInventory(module);
    expect(inventory).toEqual([
      expect.objectContaining({
        module: "env",
        name: "__date_now",
        kind: "func",
        classification: "platform-capability",
        family: "clock",
        ownerIssue: 4577,
        nativeFallback: false,
      }),
    ]);

    const requirement = clockRequirement(module, "none");
    expect(requirement).toEqual({
      id: "clock",
      abiNamespace: "js2wasm:capability/clock",
      abiVersion: 1,
      permissions: ["clock:read"],
      selectedProviders: ["embedder"],
      compatibleProviders: ["wasi-preview1", "embedder"],
      imports: [
        {
          module: "env",
          name: "__date_now",
          kind: "func",
          params: [],
          results: ["f64"],
        },
      ],
    });
    expect(validatePlatformCapabilityRequirements([requirement], "none")).toEqual([]);
  });

  it("fails manifest validation on signature drift or an incomplete embedder contract", () => {
    const exact = clockRequirement(moduleWithClockImport(), "none");
    const drifted = {
      ...exact,
      imports: exact.imports.map((entry) => ({ ...entry, results: ["i32"] })),
    };
    expect(validatePlatformCapabilityRequirements([drifted], "none")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          capability: "clock",
          provider: "embedder",
          code: "provider-import-mismatch",
        }),
      ]),
    );

    expect(validatePlatformCapabilityRequirements([{ ...exact, imports: [] }], "none")).toEqual([
      expect.objectContaining({
        capability: "clock",
        provider: "embedder",
        code: "provider-import-mismatch",
      }),
    ]);
  });

  it.each(["declare function __date_now(): number;", "declare const __date_now: () => number;"])(
    "does not take the clock from the program's own %s",
    async (declaration) => {
      const result = await compile(
        `${declaration}
        export function calendarYear(): number { return new Date().getFullYear(); }
        export function ambientClock(): number { return __date_now(); }`,
        { skipSemanticDiagnostics: true },
      );
      expect(result.success).toBe(false);
      expect(result.errors[0]?.message).toContain("does not support '__date_now'");
    },
  );

  it("does not confuse a property name with the reserved clock value binding", async () => {
    const result = await compile(
      `
        const holder = { __date_now: (): number => 123 };
        export function calendarYear(): number { return new Date().getFullYear(); }
        export function propertyClock(): number { return holder.__date_now(); }
      `,
      {
        fileName: "issue-4577-clock-property-name-control.ts",
        target: "standalone",
        skipSemanticDiagnostics: true,
      },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    expect(result.capabilityRequirements?.some(({ id }) => id === "clock")).toBe(true);
    const imports = buildCompiledImports(result, { dateNow: () => 1_734_220_800_000 });
    const { instance } = await WebAssembly.instantiate(result.binary, imports);
    imports.setInstance?.(instance);
    expect((instance.exports.calendarYear as () => number)()).toBe(2024);
    expect((instance.exports.propertyClock as () => number)()).toBe(123);
  });

  it("keeps a cross-source __date_now export alias separate from Date snapshots", async () => {
    const result = await compileMulti(
      {
        "./calendar.ts": `
          export function calendarYear(): number { return new Date().getFullYear(); }
        `,
        "./source-clock.ts": `
          export function provider(): number { return 123; }
          export { provider as __date_now };
        `,
        "./entry.ts": `
          import { calendarYear } from "./calendar";
          import { __date_now as sourceClock } from "./source-clock";
          export function readCalendar(): number { return calendarYear(); }
          export function readSourceClock(): number { return sourceClock(); }
        `,
      },
      "./entry.ts",
      {
        target: "standalone",
        skipSemanticDiagnostics: true,
      },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([
      { module: "env", name: "__date_now", kind: "function" },
    ]);
    const imports = buildCompiledImports(result, { dateNow: () => 86_400_000 });
    const { instance } = await WebAssembly.instantiate(result.binary, imports);
    imports.setInstance?.(instance);
    expect((instance.exports.readSourceClock as () => number)()).toBe(123);
    expect((instance.exports.readCalendar as () => number)()).toBe(1970);
  });

  it("does not let a same-source Date parameter borrow the ambient clock lowering", async () => {
    const result = await compile(
      `
          class ShadowDate {
            now(): number { return 123; }
            UTC(year: number): number { return year + 10; }
            parse(_value: string): number { return 3; }
          }
          function readShadow(Date: ShadowDate): number {
            return Date.now() + Date.UTC(2) + Date.parse("ignored");
          }
          export function calendarYear(): number { return new Date().getFullYear(); }
          export function shadowedDateStatics(): number { return readShadow(new ShadowDate()); }
        `,
      {
        fileName: `issue-4577-clock-date-shadow.ts`,
        target: "standalone",
        skipSemanticDiagnostics: true,
      },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    expect(result.capabilityRequirements?.some(({ id }) => id === "clock")).toBe(true);
    expect(
      WebAssembly.Module.imports(new WebAssembly.Module(result.binary)).filter(
        ({ module, name }) => module === "env" && name === "__date_now",
      ),
    ).toEqual([{ module: "env", name: "__date_now", kind: "function" }]);
    const imports = buildCompiledImports(result, { dateNow: () => 1_734_220_800_000 });
    const { instance } = await WebAssembly.instantiate(result.binary, imports);
    imports.setInstance?.(instance);
    expect((instance.exports.calendarYear as () => number)()).toBe(2024);
    expect((instance.exports.shadowedDateStatics as () => number)()).toBe(138);
  });

  it("does not let a cross-source Date parameter borrow the module clock lowering", async () => {
    const result = await compileMulti(
      {
        "./calendar.ts": `
            export function calendarYear(): number { return new Date().getFullYear(); }
          `,
        "./shadow.ts": `
            class ShadowDate {
              now(): number { return 123; }
              UTC(year: number): number { return year + 10; }
              parse(_value: string): number { return 3; }
            }
            function readShadow(Date: ShadowDate): number {
              return Date.now() + Date.UTC(2) + Date.parse("ignored");
            }
            export function shadowedDateStatics(): number { return readShadow(new ShadowDate()); }
          `,
        "./entry.ts": `
            import { calendarYear } from "./calendar";
            import { shadowedDateStatics } from "./shadow";
            export function readCalendar(): number { return calendarYear(); }
            export function readShadow(): number { return shadowedDateStatics(); }
          `,
      },
      "./entry.ts",
      {
        target: "standalone",
        skipSemanticDiagnostics: true,
      },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    expect(result.capabilityRequirements?.some(({ id }) => id === "clock")).toBe(true);
    expect(
      WebAssembly.Module.imports(new WebAssembly.Module(result.binary)).filter(
        ({ module, name }) => module === "env" && name === "__date_now",
      ),
    ).toEqual([{ module: "env", name: "__date_now", kind: "function" }]);
    const imports = buildCompiledImports(result, { dateNow: () => 1_734_220_800_000 });
    const { instance } = await WebAssembly.instantiate(result.binary, imports);
    imports.setInstance?.(instance);
    expect((instance.exports.readCalendar as () => number)()).toBe(2024);
    expect((instance.exports.readShadow as () => number)()).toBe(138);
  });

  it("requires an explicit finite deps.dateNow binding for the embedder provider", async () => {
    const result = await compile(
      `
        export function readClock(): number { return new Date().getFullYear(); }
      `,
      {
        fileName: "issue-4577-clock-runtime-binding.ts",
        target: "standalone",
        skipSemanticDiagnostics: true,
      },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    expect(() => buildCompiledImports(result)).toThrow(/clock.+deps\.dateNow/i);
    const inherited = Object.create({ dateNow: Date.now });
    expect(() => buildCompiledImports(result, inherited)).toThrow(/clock.+deps\.dateNow/i);

    const imports = buildCompiledImports(result, { dateNow: () => 1_734_220_800_000 });
    const { instance } = await WebAssembly.instantiate(result.binary, imports);
    imports.setInstance?.(instance);
    expect((instance.exports.readClock as () => number)()).toBe(2024);

    const invalidImports = buildCompiledImports(result, { dateNow: () => Number.POSITIVE_INFINITY });
    const { instance: invalidInstance } = await WebAssembly.instantiate(result.binary, invalidImports);
    invalidImports.setInstance?.(invalidInstance);
    expect(() => (invalidInstance.exports.readClock as () => number)()).toThrow(/finite number/i);

    const timeClipBound = 8_640_000_000_000_000;
    for (const boundary of [-timeClipBound, timeClipBound]) {
      const boundaryImports = buildCompiledImports(result, { dateNow: () => boundary });
      expect(boundaryImports.env.__date_now!()).toBe(boundary);
    }
    for (const outside of [-timeClipBound - 1, timeClipBound + 1]) {
      const outsideImports = buildCompiledImports(result, { dateNow: () => outside });
      expect(() => outsideImports.env.__date_now!()).toThrow(/TimeClip range/i);
    }

    let providerReads = 0;
    const switchingDeps: Record<string, unknown> = {};
    Object.defineProperty(switchingDeps, "dateNow", {
      get: () => {
        providerReads++;
        return providerReads === 1 ? () => 994_032_000_000 : undefined;
      },
    });
    const pinnedImports = buildCompiledImports(result, switchingDeps);
    expect(providerReads).toBe(1);
    const { instance: pinnedInstance } = await WebAssembly.instantiate(result.binary, pinnedImports);
    pinnedImports.setInstance?.(pinnedInstance);
    expect((pinnedInstance.exports.readClock as () => number)()).toBe(2001);
    expect(providerReads).toBe(1);
  });

  it("preserves the standalone UTC Date profile when the host local timezone differs", async () => {
    const result = await compile(
      `
        export function calendarStamp(): number {
          const date = new Date();
          return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
        }
      `,
      {
        fileName: "issue-4577-clock-utc-profile.ts",
        target: "standalone",
        skipSemanticDiagnostics: true,
      },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);

    const epoch = Date.parse("2024-12-31T23:30:00.000Z");
    const previousTimezone = process.env.TZ;
    process.env.TZ = "Pacific/Kiritimati";
    try {
      const hostLocal = new Date(epoch);
      expect([hostLocal.getFullYear(), hostLocal.getMonth(), hostLocal.getDate()]).toEqual([2025, 0, 1]);

      const imports = buildCompiledImports(result, { dateNow: () => epoch });
      const { instance } = await WebAssembly.instantiate(result.binary, imports);
      imports.setInstance?.(instance);
      // Standalone's established native Date profile uses zero-offset civil
      // fields. This preserves target semantics; it is not JS-host local-time
      // equivalence and therefore must not add a timezone capability/import.
      expect((instance.exports.calendarStamp as () => number)()).toBe(20_241_231);
    } finally {
      if (previousTimezone === undefined) Reflect.deleteProperty(process.env, "TZ");
      else process.env.TZ = previousTimezone;
    }
  });

  it("rejects duplicate capability requirement identities before binding authority", async () => {
    const result = await compile(
      `
        export function readClock(): number { return new Date().getFullYear(); }
      `,
      {
        fileName: "issue-4577-clock-duplicate-requirement.ts",
        target: "standalone",
        skipSemanticDiagnostics: true,
      },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const manifest = result.adapterManifest!;
    const clock = manifest.capabilities.find(({ id }) => id === "clock")!;
    const duplicated = { ...manifest, capabilities: [...manifest.capabilities, clock] };

    expect(validateJavaScriptAdapterManifest(duplicated)).toEqual(
      expect.arrayContaining([expect.stringMatching(/duplicate capability requirement 'clock' appears 2 times/)]),
    );
    expect(() => buildCompiledAdapterImports(duplicated, { dateNow: () => 1 })).toThrow(
      /duplicate capability requirement 'clock'/,
    );
  });

  it("rejects duplicate exact import descriptors and capability ownership claims", async () => {
    const result = await compile(
      `
        export function readClock(): number { return new Date().getFullYear(); }
      `,
      {
        fileName: "issue-4577-clock-duplicate-import.ts",
        target: "standalone",
        skipSemanticDiagnostics: true,
      },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const manifest = result.adapterManifest!;
    const clockDescriptor = manifest.imports.find(({ module, name }) => module === "env" && name === "__date_now")!;
    const duplicateDescriptor = { ...manifest, imports: [...manifest.imports, clockDescriptor] };
    expect(validateJavaScriptAdapterManifest(duplicateDescriptor)).toEqual(
      expect.arrayContaining([expect.stringMatching(/duplicate adapter import 'env::__date_now' appears 2 times/)]),
    );
    expect(() => buildCompiledAdapterImports(duplicateDescriptor, { dateNow: () => 1 })).toThrow(
      /duplicate adapter import 'env::__date_now'/,
    );

    const duplicateOwnership = {
      ...manifest,
      capabilities: manifest.capabilities.map((requirement) =>
        requirement.id === "clock"
          ? { ...requirement, imports: [...requirement.imports, requirement.imports[0]!] }
          : requirement,
      ),
    };
    expect(validateJavaScriptAdapterManifest(duplicateOwnership)).toEqual(
      expect.arrayContaining([expect.stringMatching(/capability import 'env::__date_now' has 2 ownership claims/)]),
    );
  });

  // (#8057) The JS-host clock provider left main with the JS host mode.
  it("keeps the WASI clock selection and ABI unchanged", async () => {
    const wasi = await compile(`export function now(): number { return Date.now(); }`, {
      fileName: "issue-4577-clock-wasi-control.ts",
      target: "wasi",
    });
    expect(wasi.success, wasi.errors.map(({ message }) => message).join("\n")).toBe(true);
    expect(wasi.capabilityProviderDiagnostics).toEqual([]);
    expect(wasi.capabilityRequirements).toContainEqual(
      expect.objectContaining({
        id: "clock",
        selectedProviders: ["wasi-preview1"],
        imports: [
          {
            module: "wasi_snapshot_preview1",
            name: "clock_time_get",
            kind: "func",
            params: ["i32", "i64", "i32"],
            results: ["i32"],
          },
        ],
      }),
    );
  });
});
