// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import {
  EXTERNREF_GLOBAL_INTRINSIC_SIGNATURE,
  INTRINSIC_DEFINITIONS,
  INTRINSIC_SIGNATURE_VERSION,
} from "../src/ir/intrinsics.js";
import {
  asBlockId,
  asValueId,
  forEachInstrDeep,
  irVal,
  type IrFunction,
  type IrInstr,
  type IrType,
} from "../src/ir/nodes.js";
import {
  projectRuntimeBackendRequirements,
  RuntimeManifestBuilder,
  RuntimeManifestInvariantError,
  RUNTIME_PROVIDERS,
  STRING_CONST_POLICY_DISABLED,
  STRING_CONST_RUNTIME_PROVIDER_IDS,
  type RuntimeManifestPolicy,
  type RuntimeProviderDefinition,
  type StringConstPolicy,
} from "../src/ir/runtime-manifest.js";
import {
  RUNTIME_HOST_CAPABILITY_RECORDS,
  resolveRuntimeHostCapabilityRecord,
} from "../src/ir/runtime-host-capabilities.js";
import { buildImports } from "../src/runtime.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { jsFacingExports } from "./helpers/compile.js";

const identities = createTestIrFunctionIdentityFactory("issue-3526-string-boundary-const");
const STRING: IrType = { kind: "string" };

const HOST_CONST: StringConstPolicy = { storage: "host" };
const NATIVE_CONST: StringConstPolicy = { storage: "native" };

/** A lone high surrogate — not a Unicode scalar, so it cannot be its own field name. */
const LONE = "x\uD800y";

function policy(stringConst?: StringConstPolicy): RuntimeManifestPolicy {
  return { target: "host", backend: "wasmgc", ...(stringConst ? { stringConst } : {}) };
}

function instrsOf(fn: IrFunction): IrInstr[] {
  const found: IrInstr[] = [];
  const scan = (buffer: readonly IrInstr[]): void => {
    for (const root of buffer) forEachInstrDeep(root, (instr) => found.push(instr));
  };
  for (const block of fn.blocks) scan(block.instrs);
  for (const state of fn.asyncPlan?.states ?? []) scan(state.body);
  return found;
}

/**
 * One hand-built owner carrying exactly the `string.const` instructions
 * from-ast emits for the given literals, and nothing else.
 *
 * It carries no `intrinsic` instruction and no async plan — which is the whole
 * point: without `stringConstDemand` this owner freezes NO manifest at all, and
 * the attachment that now lives inside the freeze would never run.
 */
function constFunction(name: string, values: readonly string[]): IrFunction {
  const instrs: IrInstr[] = values.map(
    (value, index) =>
      ({
        kind: "string.const",
        value,
        result: asValueId(index),
        resultType: irVal({ kind: "externref" }),
      }) as unknown as IrInstr,
  );
  return {
    unitId: identities.next(name).unitId,
    name,
    params: [],
    resultTypes: [STRING],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs,
        terminator: { kind: "return", values: [asValueId(0)] },
      },
    ],
    exported: false,
    valueCount: values.length,
    funcKind: "regular",
  } as unknown as IrFunction;
}

function prepare(values: readonly string[], stringConst: StringConstPolicy, name = "consts") {
  const utf16 = values.some((value) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value),
  );
  const prepared = prepareIrRuntimeManifest({
    functions: [constFunction(name, values)],
    sourceFile: "/repo/string-const.ts",
    policy: policy(stringConst),
    stringConstDemand: { literal: values.length > 0, utf16 },
  });
  if (!prepared) throw new Error("expected a non-empty runtime manifest");
  return prepared;
}

/** (#7357) Read exports the way an embedder does: native-first results cross the compiled JS value adapter. */
async function instantiate(result: CompileResult): Promise<Record<string, (...args: never[]) => unknown>> {
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  imports.setInstance?.(instance);
  return jsFacingExports(result, instance) as Record<string, (...args: never[]) => unknown>;
}

// --------------------------------------------------------------------------
// (a) contract — two feature rows, four arms, ONE new signature
// --------------------------------------------------------------------------

describe("#3526 F2-S8 string-const contract", () => {
  it("mints ONE signature, and it is the catalogue's only empty-parameter one", () => {
    expect(EXTERNREF_GLOBAL_INTRINSIC_SIGNATURE).toEqual({
      version: INTRINSIC_SIGNATURE_VERSION,
      params: [],
      result: irVal({ kind: "externref" }),
    });
    // The whole point of the signature: it describes a VALUE. Nothing else in
    // the catalogue carries it, so a row with it can only be a storage row.
    const emptyParamRows = (RUNTIME_PROVIDERS as readonly RuntimeProviderDefinition[]).filter(
      (provider) => provider.signature !== undefined && provider.signature.params.length === 0,
    );
    const valueRows = emptyParamRows.filter((provider) => provider.signature === EXTERNREF_GLOBAL_INTRINSIC_SIGNATURE);
    expect(valueRows.map((provider) => provider.id).sort()).toEqual([...STRING_CONST_RUNTIME_PROVIDER_IDS].sort());
    // (#7354 D1) The nullary CALLs, the dynamic `undefined` value and (#7354 F1) the run-time abort, carry their
    // own signatures, never the VALUE one.
    const callRows = emptyParamRows.filter((provider) => !valueRows.includes(provider));
    expect(callRows.map((provider) => provider.id)).toEqual([
      "native.js.value.undefined",
      "native.js.value.unsupported",
    ]);
    expect(callRows[0]!.signature).toBe(INTRINSIC_DEFINITIONS["js.value.undefined"].signature);
    expect(callRows[1]!.signature).toBe(INTRINSIC_DEFINITIONS["js.value.unsupported"].signature);
    for (const row of callRows) expect(row.signature).not.toBe(EXTERNREF_GLOBAL_INTRINSIC_SIGNATURE);
  });

  it("is FOUR-armed — two authorities × two namespaces", () => {
    expect([...STRING_CONST_RUNTIME_PROVIDER_IDS]).toEqual([
      "host.js.string.const",
      "host.js.string.const.utf16",
      "native.js.string.const",
      "native.js.string.const.utf16",
    ]);
    const rows = (RUNTIME_PROVIDERS as readonly RuntimeProviderDefinition[]).filter((provider) =>
      (STRING_CONST_RUNTIME_PROVIDER_IDS as readonly string[]).includes(provider.id),
    );
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row.signature).toBe(EXTERNREF_GLOBAL_INTRINSIC_SIGNATURE);
  });

  it("names the two GLOBAL capability records on the host rows, and no capability on the native ones", () => {
    const byId = new Map(
      (RUNTIME_PROVIDERS as readonly RuntimeProviderDefinition[]).map((provider) => [provider.id, provider]),
    );
    expect(byId.get("host.js.string.const")!.implementation).toEqual({
      kind: "host-global",
      capability: "string.const",
    });
    expect(byId.get("host.js.string.const.utf16")!.implementation).toEqual({
      kind: "host-global",
      capability: "string.const.utf16",
    });
    expect(byId.get("host.js.string.const")!.hostCapabilities).toEqual(["string.const"]);
    expect(byId.get("host.js.string.const.utf16")!.hostCapabilities).toEqual(["string.const.utf16"]);
    // The native twins name the SAME ABI role: natively a lone surrogate is a
    // plain u16 code unit in an interned literal, so there is no second
    // namespace to select.
    for (const id of ["native.js.string.const", "native.js.string.const.utf16"] as const) {
      expect(byId.get(id)!.implementation).toEqual({ kind: "native-global", role: "native-string-literal" });
      expect(byId.get(id)!.hostCapabilities).toEqual([]);
    }
    // The records the host rows point at — module and SCHEME, never a field.
    const literal = resolveRuntimeHostCapabilityRecord(RUNTIME_HOST_CAPABILITY_RECORDS, "string.const");
    const utf16 = resolveRuntimeHostCapabilityRecord(RUNTIME_HOST_CAPABILITY_RECORDS, "string.const.utf16");
    expect(literal).toMatchObject({ kind: "global", module: "string_constants", field: { scheme: "literal" } });
    expect(utf16).toMatchObject({
      kind: "global",
      module: "string_constants16",
      field: { scheme: "literal-utf16-hex" },
    });
  });

  it("is invisible to the async backend projection", () => {
    const rows = (RUNTIME_PROVIDERS as readonly RuntimeProviderDefinition[]).filter((provider) =>
      (STRING_CONST_RUNTIME_PROVIDER_IDS as readonly string[]).includes(provider.id),
    );
    expect(projectRuntimeBackendRequirements(rows)).toEqual([]);
    const frozen = prepare(["hello"], HOST_CONST).manifest;
    expect(frozen.backendRequirements).toEqual([]);
  });

  it("carries NO intrinsic instruction — the demand is requested at freeze", () => {
    const fn = constFunction("literals", ["hello", ""]);
    expect(instrsOf(fn).some((instr) => instr.kind === "intrinsic")).toBe(false);
    const frozen = prepare(["hello", ""], HOST_CONST).manifest;
    expect(frozen.intrinsicUses).toEqual([]);
    // A surrogate-free module freezes exactly ONE row.
    expect(frozen.features).toEqual(["js.string.const"]);
    // …and a module with a lone surrogate freezes BOTH: the surrogate-free
    // literals still need `string_constants`.
    expect(prepare(["hello", LONE], HOST_CONST).manifest.features).toEqual([
      "js.string.const",
      "js.string.const.utf16",
    ]);
  });
});

// --------------------------------------------------------------------------
// (b) policy — the frozen row is the authority
// --------------------------------------------------------------------------

describe("#3526 F2-S8 provider policy", () => {
  it("refuses the arm its caller resolved to unsupported, naming the seam and the policy", () => {
    // A failed freeze puts the builder in its terminal `failed` state, so each
    // assertion needs its own builder rather than a second call on one.
    const refuse = (feature: "js.string.const" | "js.string.const.utf16") => {
      const builder = new RuntimeManifestBuilder(policy(STRING_CONST_POLICY_DISABLED));
      builder.requestFeature(feature);
      return () => builder.freeze();
    };
    expect(refuse("js.string.const")).toThrowError(
      /runtime feature js\.string\.const is unavailable under string-const policy storage=unsupported/,
    );
    expect(refuse("js.string.const.utf16")).toThrowError(
      /runtime feature js\.string\.const\.utf16 is unavailable under string-const policy storage=unsupported/,
    );
    expect(refuse("js.string.const")).toThrowError(
      expect.objectContaining<RuntimeManifestInvariantError>({ code: "provider-target-unavailable" }),
    );
  });

  it("defaults an omitted policy closed and publishes the resolved decision", () => {
    const builder = new RuntimeManifestBuilder({ target: "host", backend: "wasmgc" });
    builder.requestFeature("math.sqrt");
    const frozen = builder.freeze();
    expect(frozen.policy.stringConst).toEqual(STRING_CONST_POLICY_DISABLED);
    expect(STRING_CONST_POLICY_DISABLED).toEqual({ storage: "unsupported" });
  });

  it("names ONLY the namespaces the module actually imports", () => {
    // A surrogate-free module must not claim `string_constants16`; that is the
    // whole reason the seam has two features rather than one row asking for
    // both capabilities.
    const plain = prepare(["hello", "", "ab"], HOST_CONST).manifest;
    expect(plain.hostCapabilities).toEqual(["string.const"]);
    expect(plain.hostCapabilityRecords.map((record) => record.capability)).toEqual(["string.const"]);
    const surrogate = prepare(["hello", LONE], HOST_CONST).manifest;
    expect(surrogate.hostCapabilities).toEqual(["string.const", "string.const.utf16"]);
  });

  it("freezes NOTHING when the demand is absent — the early-return coupling, stated", () => {
    // `prepareStringConst` runs after `prepareBuiltFnRuntimeManifest`'s
    // `if (!runtime) return { entries }`. An owner carrying only `string.const`
    // has no intrinsic and no async plan, so WITHOUT the demand the freeze
    // returns undefined and no literal would ever be given `storage` — the same
    // bytes on the host lane, and therefore invisible to a byte matrix. This is
    // the pin that makes the coupling falsifiable.
    const withoutDemand = prepareIrRuntimeManifest({
      functions: [constFunction("no-demand", ["hello"])],
      sourceFile: "/repo/string-const.ts",
      policy: policy(HOST_CONST),
    });
    expect(withoutDemand).toBeUndefined();
    const withDemand = prepareIrRuntimeManifest({
      functions: [constFunction("with-demand", ["hello"])],
      sourceFile: "/repo/string-const.ts",
      policy: policy(HOST_CONST),
      stringConstDemand: { literal: true, utf16: false },
    });
    expect(withDemand).toBeDefined();
    expect(withDemand!.manifest.features).toEqual(["js.string.const"]);
  });
});

// --------------------------------------------------------------------------
// (c) end-to-end behaviour is unchanged — the label moved, nothing else
// --------------------------------------------------------------------------

describe("#3526 F2-S8 end-to-end behaviour is unchanged", () => {
  it("imports no string_constants namespace on any native-strings lane", async () => {
    for (const options of [{ nativeStrings: true }, { target: "standalone" as const }, { target: "wasi" as const }]) {
      const result = await compile(`export function f(): string { return "hello"; }`, options);
      expect(result.success).toBe(true);
      expect(result.wat).not.toContain('(import "string_constants"');
      expect(result.wat).not.toContain('(import "string_constants16"');
    }
  });

  it("interns a duplicated native literal exactly ONCE", async () => {
    const interned = async (source: string): Promise<string[]> => {
      const result = await compile(source, { target: "standalone" });
      expect(result.success).toBe(true);
      return [...result.wat.matchAll(/\(global \$(__strlit_\d+)/g)].map((match) => match[1]!);
    };
    // `"same"` is returned by two different functions and still interns once,
    // so DUP carries exactly as many literal globals as the single-use ASCII
    // fixture does.
    const single = await interned(`export function f(): string { return "hello"; }`);
    const duplicated = await interned(
      `export function f(): string { return "same"; }\nexport function g(): string { return "same"; }`,
    );
    expect(duplicated).toHaveLength(single.length);
  });

  it("answers every hazardous literal shape exactly as JavaScript does", async () => {
    const source = `
export function empty(): string { return ""; }
export function ascii(): string { return "hello"; }
export function bmp(): string { return "grüße→ä"; }
export function pair(): string { return "a\u{1F600}b"; }
export function lone(): string { return "x\uD800y"; }
export function loneLength(): number { return "x\uD800y".length; }
export function long2000(): string { return "${"x".repeat(2000)}"; }
export function sharedA(): string { return "shared"; }
export function sharedB(): string { return "shared"; }
`;
    const result = await compile(source);
    expect(result.success).toBe(true);
    const exports = await instantiate(result);
    expect(exports.empty!()).toBe("");
    expect(exports.ascii!()).toBe("hello");
    expect(exports.bmp!()).toBe("grüße→ä");
    expect(exports.pair!()).toBe("a\u{1F600}b");
    expect(exports.lone!()).toBe("x\uD800y");
    // The lone surrogate is TWO UTF-16 code units plus the two ASCII ones.
    expect(exports.loneLength!()).toBe(3);
    expect(exports.long2000!()).toBe("x".repeat(2000));
    expect(exports.sharedA!()).toBe("shared");
    expect(exports.sharedB!()).toBe(exports.sharedA!());
  });

  it("compiles the same literals on a native-strings lane and on linear", async () => {
    const nativeSource = `
export function empty(): string { return ""; }
export function ascii(): string { return "hello"; }
export function bmp(): string { return "grüße→ä"; }
export function pair(): string { return "a\u{1F600}b"; }
export function lone(): string { return "x\uD800y"; }
export function long2000(): string { return "${"x".repeat(2000)}"; }
`;
    for (const options of [{ nativeStrings: true }, { target: "standalone" as const }]) {
      const result = await compile(nativeSource, options);
      expect(result.success).toBe(true);
      expect(result.binary.length).toBeGreaterThan(0);
    }
    // Linear admits only literals with an ASCII proof — the non-ASCII ones are
    // REJECTED there, and that rejection is a control, not a regression.
    const linear = await compile(
      `export function ascii(): string { return "hello"; }\nexport function empty(): string { return ""; }`,
      { target: "linear" },
    );
    expect(linear.success).toBe(true);
    expect(linear.binary.length).toBeGreaterThan(0);
  });
});

// --------------------------------------------------------------------------
// (e) validation — the two new kinds are policed at both ends
// --------------------------------------------------------------------------

function freezeWithProviders(mutate: (provider: RuntimeProviderDefinition) => RuntimeProviderDefinition) {
  const builder = new RuntimeManifestBuilder(
    { target: "host", backend: "wasmgc", stringConst: HOST_CONST },
    { providers: RUNTIME_PROVIDERS.map(mutate) as never },
  );
  builder.requestFeature("js.string.const");
  return () => builder.freeze();
}

describe("#3526 F2-S8 host-global / native-global validation", () => {
  it("refuses a host-global provider naming a FUNC capability", () => {
    expect(
      freezeWithProviders((provider) =>
        provider.id === "host.js.string.const"
          ? ({
              ...provider,
              implementation: { kind: "host-global", capability: "string.len" },
              hostCapabilities: ["string.len"],
            } as never)
          : provider,
      ),
    ).toThrowError(/host-global provider host\.js\.string\.const names non-global host capability string\.len/);
  });

  it("refuses a host-global provider that does not request its own capability", () => {
    expect(
      freezeWithProviders((provider) =>
        provider.id === "host.js.string.const" ? ({ ...provider, hostCapabilities: [] } as never) : provider,
      ),
    ).toThrowError(
      /host-global provider host\.js\.string\.const does not request its own host capability string\.const/,
    );
  });

  it("refuses a native-global provider that requests a host capability", () => {
    const builder = new RuntimeManifestBuilder(
      { target: "host", backend: "wasmgc", stringConst: NATIVE_CONST },
      {
        providers: RUNTIME_PROVIDERS.map((provider) =>
          provider.id === "native.js.string.const"
            ? ({ ...provider, hostCapabilities: ["string.const"] } as never)
            : provider,
        ) as never,
      },
    );
    builder.requestFeature("js.string.const");
    expect(() => builder.freeze()).toThrowError(
      /native-global provider native\.js\.string\.const cannot request concrete host capabilities/,
    );
  });

  it("refuses an unknown ABI role", () => {
    const builder = new RuntimeManifestBuilder(
      { target: "host", backend: "wasmgc", stringConst: NATIVE_CONST },
      {
        providers: RUNTIME_PROVIDERS.map((provider) =>
          provider.id === "native.js.string.const"
            ? ({ ...provider, implementation: { kind: "native-global", role: "vec" } } as never)
            : provider,
        ) as never,
      },
    );
    builder.requestFeature("js.string.const");
    expect(() => builder.freeze()).toThrowError(
      /native-global provider native\.js\.string\.const names unknown ABI role vec/,
    );
  });

  it("keeps the ABI role closed at the TYPE level too", () => {
    // @ts-expect-error — `role` admits exactly one spelling; a second one is a
    // compile error rather than a lowering-time surprise.
    const bad: RuntimeProviderDefinition["implementation"] = { kind: "native-global", role: "vec" };
    expect(bad).toBeDefined();
  });

  it("STILL refuses a host-callable provider naming a global capability", () => {
    // The F2-S2 refusal is kept, not inverted: giving a global capability a
    // provider is exactly why a SECOND kind exists.
    const builder = new RuntimeManifestBuilder(
      { target: "host", backend: "wasmgc" },
      {
        providers: RUNTIME_PROVIDERS.map((provider) =>
          provider.id === "host.js.number.box"
            ? ({ ...provider, implementation: { kind: "host-callable", capability: "string.const" } } as never)
            : provider,
        ) as never,
      },
    );
    builder.requestFeature("math.sqrt");
    expect(() => builder.freeze()).toThrowError(
      /host-callable provider host\.js\.number\.box names non-callable host capability string\.const/,
    );
  });
});
