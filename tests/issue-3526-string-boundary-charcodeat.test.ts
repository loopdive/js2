// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #3526 F2-S7 — the guarded `s.charCodeAt(i)` READ moves under manifest
// authority. Family 2's fifth slice, and the first with TWO producers.
//
// The seam looks like its four predecessors and is not shaped like any of them:
//
//  * **two producers reach WasmGC codegen.** The PLAN path emits an `intrinsic`
//    call whose SYMBOL already names the lane (`__jsstr_charCodeAt` /
//    `__str_charCodeAt`, chosen by `stringMethodPlan` at plan time — 35 of the
//    census's 65 byte cells); the INSTR path emits a `string.char_code_at`
//    instruction, minted only with receiver-encoding evidence, carrying the
//    semantic provider `__ir_string_char_code_at` (5 cells, of which 4 reach
//    the WasmGC resolve arm). An instruction-only demand scan — the F2-S3 /
//    F2-S4 template — would freeze a row for those 4 cells and leave the 35
//    plan-path calls with no row to be checked against. So the demand counts
//    BOTH, and the migration splits in two:
//
//      - the INSTR path's arm is the R6-shaped decision: it stops reading
//        `ctx.nativeStrings` and materializes whichever authority the frozen
//        row names;
//      - the PLAN path's two arms keep their materializers and VERIFY the
//        plan-time symbol against the frozen row, fail-closed. The policy
//        refuses; it never re-lowers. Re-deciding there would be from-ast-side
//        vocabulary (#2955), and is named as a later slice.
//
//  * **neither authority is an import.** Both are DEFINED helpers minted on
//    demand — which is why both provider rows are `runtime-callable` and the
//    twin discriminates on the provider ID, not the implementation kind. The
//    host row carries TWO capabilities (`string.char_code_at`, `string.len`)
//    because `__jsstr_charCodeAt` CLOSES OVER both builtins to answer `NaN`
//    instead of trapping (#2003); they are what the helper needs registered,
//    not what the helper is.
//
//  * **the signature is not the record's ABI.** `wasm:js-string.charCodeAt` is
//    `(externref, i32) -> i32` and traps out of range; the seam both
//    authorities implement is the guarded `(externref, i32) -> f64`. This is
//    the first row in the catalogue where those differ on purpose.
//
//  * **sub-B**: the WasmGC `emitStringCharCodeAt` adapter's no-provider
//    fallback — the seam's second un-governed `ctx.nativeStrings` read — is
//    retired. Measured dead before removal: a temporary throw in its place was
//    reached ZERO times across the 65-cell byte matrix (which stayed
//    byte-identical WITH the throw in, WAT text included) and across 39 suites
//    / 604 passing tests.
//
// What this slice does NOT move, deliberately: the proof-licensed trusted /
// hoist feature (`__jsstr_charCodeAt_trusted`, and the `__str_flatten` +
// `__str_flat_charCodeAt` preheader PAIR) and its arms, `stringMethodPlan`,
// `charReadPlan`, `preferLegacyFlatSubstringCharCodeAt`, `charAt`,
// `char-code-at-helpers.ts`'s bodies, `src/ir/from-ast.ts`, and
// `string.const` (F2-S8).

import { describe, expect, it } from "vitest";
import { ASYNC_HOST_CAPABILITY_RECORDS, asAsyncHostAdapter } from "../src/ir/async-runtime-providers.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import {
  EXTERNREF_I32_TO_F64_INTRINSIC_SIGNATURE,
  INTRINSIC_DEFINITIONS,
  INTRINSIC_SIGNATURE_VERSION,
} from "../src/ir/intrinsics.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../src/ir/lower.js";
import { irIntrinsicFuncRef } from "../src/ir/callable-bindings.js";
import { IR_STRING_CHAR_CODE_AT_FN } from "../src/ir/string-runtime.js";
import { asBlockId, asValueId, forEachInstrDeep, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import {
  BOOLEAN_BOUNDARY_POLICY_DISABLED,
  EXTERN_IS_UNDEFINED_POLICY_DISABLED,
  GENERATOR_NUMBER_BOX_POLICY_DISABLED,
  NUMBER_BOUNDARY_POLICY_DISABLED,
  RuntimeManifestBuilder,
  RuntimeManifestInvariantError,
  projectRuntimeBackendRequirements,
  RUNTIME_PROVIDERS,
  STRING_CHAR_CODE_AT_POLICY_DISABLED,
  STRING_CHAR_CODE_AT_RUNTIME_FEATURES,
  STRING_CHAR_CODE_AT_RUNTIME_PROVIDER_IDS,
  STRING_COMPARE_POLICY_DISABLED,
  STRING_CONCAT_POLICY_DISABLED,
  STRING_CONST_POLICY_DISABLED,
  STRING_EQ_POLICY_DISABLED,
  STRING_LEN_POLICY_DISABLED,
  type RuntimeManifestPolicy,
  type RuntimeProviderDefinition,
  type StringCharCodeAtPolicy,
} from "../src/ir/runtime-manifest.js";
import {
  RUNTIME_HOST_CAPABILITY_RECORDS,
  resolveRuntimeHostCapabilityRecord,
} from "../src/ir/runtime-host-capabilities.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const identities = createTestIrFunctionIdentityFactory("issue-3526-string-boundary-charcodeat");
const F64 = irVal({ kind: "f64" });
const STRING = { kind: "string" } as const;

const HOST_CCA: StringCharCodeAtPolicy = { charCodeAt: "host" };
const NATIVE_CCA: StringCharCodeAtPolicy = { charCodeAt: "native" };

function instrsOf(fn: IrFunction): IrInstr[] {
  const found: IrInstr[] = [];
  const scan = (buffer: readonly IrInstr[]): void => {
    for (const root of buffer) forEachInstrDeep(root, (instr) => found.push(instr));
  };
  for (const block of fn.blocks) scan(block.instrs);
  for (const state of fn.asyncPlan?.states ?? []) scan(state.body);
  return found;
}

function policy(stringCharCodeAt: StringCharCodeAtPolicy): RuntimeManifestPolicy {
  return { target: "host", backend: "wasmgc", stringCharCodeAt };
}

/**
 * One hand-built owner carrying the exact `string.char_code_at` instruction
 * `from-ast` emits for a literal receiver. It carries no `intrinsic`
 * instruction — which is why the demand has to be requested at freeze even
 * though the KIND exists.
 */
function charCodeAtFunction(name: string, attached = false): IrFunction {
  const instr = {
    kind: "string.char_code_at",
    value: asValueId(0),
    index: asValueId(1),
    inputEncoding: "utf16",
    result: asValueId(2),
    resultType: F64,
    ...(attached ? { provider: irIntrinsicFuncRef(IR_STRING_CHAR_CODE_AT_FN) } : {}),
  } as unknown as IrInstr;
  return {
    unitId: identities.next(name).unitId,
    name,
    params: [
      { name: "s", type: STRING, value: asValueId(0) },
      { name: "i", type: irVal({ kind: "i32" }), value: asValueId(1) },
    ],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [instr],
        terminator: { kind: "return", values: [asValueId(2)] },
      },
    ],
    exported: false,
    valueCount: 3,
    funcKind: "regular",
  } as unknown as IrFunction;
}

function prepare(fn: IrFunction, stringCharCodeAt: StringCharCodeAtPolicy) {
  const prepared = prepareIrRuntimeManifest({
    functions: [fn],
    sourceFile: "/repo/string-char-code-at.ts",
    policy: policy(stringCharCodeAt),
    stringCharCodeAtDemand: true,
  });
  if (!prepared) throw new Error("expected a non-empty runtime manifest");
  return prepared;
}

// --------------------------------------------------------------------------
// (a) contract — one feature, one new signature, two runtime-callable rows
// --------------------------------------------------------------------------

const CHAR_CODE_AT_ROWS = (RUNTIME_PROVIDERS as readonly RuntimeProviderDefinition[]).filter(
  (provider) => provider.feature === "js.string.char_code_at",
);

describe("#3526 F2-S7 string-char-code-at contract", () => {
  it("governs exactly ONE feature — the GUARDED read, not the proof-licensed arms", () => {
    expect([...STRING_CHAR_CODE_AT_RUNTIME_FEATURES]).toEqual(["js.string.char_code_at"]);
  });

  it("mints ONE new signature, and it is the only one with (externref, i32) params", () => {
    expect(EXTERNREF_I32_TO_F64_INTRINSIC_SIGNATURE.version).toBe(INTRINSIC_SIGNATURE_VERSION);
    expect(EXTERNREF_I32_TO_F64_INTRINSIC_SIGNATURE.params).toEqual([
      irVal({ kind: "externref" }),
      irVal({ kind: "i32" }),
    ]);
    expect(EXTERNREF_I32_TO_F64_INTRINSIC_SIGNATURE.result).toEqual(F64);
    // No intrinsic definition carries those params — which is why the seam
    // could not reuse an existing constant. Unlike every predecessor the
    // signature is deliberately NOT the capability record's ABI: the record is
    // the raw builtin that TRAPS out of range, the seam is the guarded f64.
    const wanted = JSON.stringify(EXTERNREF_I32_TO_F64_INTRINSIC_SIGNATURE.params);
    const sharing = Object.values(INTRINSIC_DEFINITIONS).filter(
      (definition) => JSON.stringify(definition.signature.params) === wanted,
    );
    expect(sharing).toEqual([]);
    const record = resolveRuntimeHostCapabilityRecord(RUNTIME_HOST_CAPABILITY_RECORDS, "string.char_code_at");
    if (record.kind !== "func") throw new Error("string.char_code_at is not a func record");
    expect(record.results).toEqual(["i32"]);
    expect(EXTERNREF_I32_TO_F64_INTRINSIC_SIGNATURE.result).not.toEqual(irVal({ kind: "i32" }));
  });

  it("is TWO-armed, and BOTH arms are runtime-callable defined helpers", () => {
    expect([...STRING_CHAR_CODE_AT_RUNTIME_PROVIDER_IDS]).toEqual([
      "host.js.string.char_code_at",
      "native.js.string.char_code_at",
    ]);
    expect(CHAR_CODE_AT_ROWS.map((provider) => provider.id)).toEqual([
      "host.js.string.char_code_at",
      "native.js.string.char_code_at",
    ]);
    // Neither authority is an IMPORT, so neither row can be `host-callable`.
    // The consequence the twin lives with: the ID, not the kind, discriminates.
    for (const provider of CHAR_CODE_AT_ROWS) {
      expect(provider.implementation.kind).toBe("runtime-callable");
      expect(provider.signature).toEqual(EXTERNREF_I32_TO_F64_INTRINSIC_SIGNATURE);
    }
    expect(CHAR_CODE_AT_ROWS.map((provider) => (provider.implementation as { symbol: string }).symbol)).toEqual([
      "__jsstr_charCodeAt",
      "__str_charCodeAt",
    ]);
  });

  it("names TWO capability records on the host row and NONE on the native one", () => {
    // `__jsstr_charCodeAt` closes over both builtins: the raw read, and the
    // length it needs to answer NaN instead of trapping (#2003).
    expect([...CHAR_CODE_AT_ROWS[0]!.hostCapabilities]).toEqual(["string.char_code_at", "string.len"]);
    expect([...CHAR_CODE_AT_ROWS[1]!.hostCapabilities]).toEqual([]);
    for (const capability of ["string.char_code_at", "string.len"] as const) {
      const record = resolveRuntimeHostCapabilityRecord(RUNTIME_HOST_CAPABILITY_RECORDS, capability);
      expect(record.module).toBe("wasm:js-string");
      expect(record.kind).toBe("func");
    }
  });

  it("is excluded from the async projection TWICE, by two different mechanisms", () => {
    // (1) the capability RECORDS, by id — `asAsyncHostAdapter`'s seven-id
    // filter, the same trap the compare / eq / len rows document.
    for (const capability of ["string.char_code_at", "string.len"] as const) {
      const record = resolveRuntimeHostCapabilityRecord(RUNTIME_HOST_CAPABILITY_RECORDS, capability);
      expect(ASYNC_HOST_CAPABILITY_RECORDS.map((entry) => entry.capability)).not.toContain(capability);
      expect(() => asAsyncHostAdapter(record)).toThrowError(/is not an async capability/);
    }
    // (2) the provider ROWS, by kind — the backend-requirement projection
    // `continue`s past anything that is not host-capability / host-managed /
    // native-managed, so a `runtime-callable` row contributes nothing and can
    // never mix a host and a native async projection.
    expect(projectRuntimeBackendRequirements(CHAR_CODE_AT_ROWS)).toEqual([]);
  });

  it("carries NO intrinsic instruction — the demand is requested at freeze", () => {
    const fn = charCodeAtFunction("noIntrinsic");
    expect(instrsOf(fn).some((instr) => instr.kind === "intrinsic")).toBe(false);
    expect(instrsOf(fn).some((instr) => instr.kind === "string.char_code_at")).toBe(true);
    expect(
      prepareIrRuntimeManifest({
        functions: [fn],
        sourceFile: "/repo/string-char-code-at.ts",
        policy: policy(HOST_CCA),
      }),
    ).toBeUndefined();
    expect(prepare(fn, HOST_CCA).manifest.features).toEqual(["js.string.char_code_at"]);
  });

  it("publishes both records when host answers and neither when native does", () => {
    expect(prepare(charCodeAtFunction("pubHost"), HOST_CCA).manifest.hostCapabilities).toEqual([
      "string.char_code_at",
      "string.len",
    ]);
    expect(prepare(charCodeAtFunction("pubNative"), NATIVE_CCA).manifest.hostCapabilities).toEqual([]);
  });
});

// --------------------------------------------------------------------------
// (b) provider policy — both arms, the refusal, and the defaults
// --------------------------------------------------------------------------

describe("#3526 F2-S7 provider policy", () => {
  it("refuses the arm its caller resolved to unsupported, naming the feature and the policy", () => {
    expect(() => prepare(charCodeAtFunction("refused"), STRING_CHAR_CODE_AT_POLICY_DISABLED)).toThrowError(
      expect.objectContaining<RuntimeManifestInvariantError>({ code: "provider-target-unavailable" }),
    );
    expect(() => prepare(charCodeAtFunction("refused2"), STRING_CHAR_CODE_AT_POLICY_DISABLED)).toThrowError(
      /js\.string\.char_code_at is unavailable under string-char-code-at policy charCodeAt=unsupported/,
    );
  });

  it("defaults an omitted policy closed and publishes the resolved decision", () => {
    const builder = new RuntimeManifestBuilder({ target: "host", backend: "wasmgc" });
    builder.requestFeature("math.sqrt");
    const frozen = builder.freeze();
    expect(frozen.policy.stringCharCodeAt).toEqual(STRING_CHAR_CODE_AT_POLICY_DISABLED);
    // (#3526 F2-S7) NINE independent policies now, not one widened field.
    expect(frozen.policy.numberBoundary).toEqual(NUMBER_BOUNDARY_POLICY_DISABLED);
    expect(frozen.policy.booleanBoundary).toEqual(BOOLEAN_BOUNDARY_POLICY_DISABLED);
    expect(frozen.policy.externIsUndefined).toEqual(EXTERN_IS_UNDEFINED_POLICY_DISABLED);
    expect(frozen.policy.generatorNumberBox).toEqual(GENERATOR_NUMBER_BOX_POLICY_DISABLED);
    expect(frozen.policy.stringCompare).toEqual(STRING_COMPARE_POLICY_DISABLED);
    expect(frozen.policy.stringEq).toEqual(STRING_EQ_POLICY_DISABLED);
    expect(frozen.policy.stringLen).toEqual(STRING_LEN_POLICY_DISABLED);
    expect(frozen.policy.stringConcat).toEqual(STRING_CONCAT_POLICY_DISABLED);
    // (#3526 F2-S8) …and family 2's last: the literal-storage seam.
    expect(frozen.policy.stringConst).toEqual(STRING_CONST_POLICY_DISABLED);
  });

  it("resolves independently of compare, eq, len, concat and every family-1 arm", () => {
    const prepared = prepareIrRuntimeManifest({
      functions: [charCodeAtFunction("independent")],
      sourceFile: "/repo/string-char-code-at.ts",
      policy: {
        target: "host",
        backend: "wasmgc",
        numberBoundary: NUMBER_BOUNDARY_POLICY_DISABLED,
        booleanBoundary: BOOLEAN_BOUNDARY_POLICY_DISABLED,
        externIsUndefined: EXTERN_IS_UNDEFINED_POLICY_DISABLED,
        generatorNumberBox: GENERATOR_NUMBER_BOX_POLICY_DISABLED,
        stringCompare: STRING_COMPARE_POLICY_DISABLED,
        stringEq: STRING_EQ_POLICY_DISABLED,
        stringLen: STRING_LEN_POLICY_DISABLED,
        stringConcat: STRING_CONCAT_POLICY_DISABLED,
        stringCharCodeAt: NATIVE_CCA,
      },
      stringCharCodeAtDemand: true,
    });
    expect(prepared?.manifest.providers.map((provider) => provider.id)).toEqual(["native.js.string.char_code_at"]);
  });

  it("adds no row when nothing calls charCodeAt", () => {
    const lenOnly = new RuntimeManifestBuilder({
      target: "host",
      backend: "wasmgc",
      stringLen: { len: "host" },
      stringCharCodeAt: HOST_CCA,
    });
    lenOnly.requestFeature("js.string.len");
    const frozen = lenOnly.freeze();
    expect(frozen.features).toEqual(["js.string.len"]);
    expect(frozen.hostCapabilities).toEqual(["string.len"]);
    expect(frozen.hostCapabilities).not.toContain("string.char_code_at");
  });
});

// --------------------------------------------------------------------------
// (e) sub-B — the string.char_code_at emitter has ONE authority
// --------------------------------------------------------------------------

function lowerResolver(): IrLowerResolver {
  return {
    resolveFunc: () => 0,
    resolveGlobal: () => 0,
    resolveType: () => 3,
    resolveString: () => ({ kind: "ref", typeIdx: 3 }),
  } as unknown as IrLowerResolver;
}

describe("#3526 F2-S7 string.char_code_at has ONE emit authority", () => {
  it("refuses to lower an unattached string.char_code_at instead of re-deciding the lane", () => {
    // Honest scope, the F2-S3/F2-S4 disclosure repeated because it applies
    // verbatim: this pin holds on BOTH trees. A hand-built resolver carries no
    // string runtime, so the emitter refuses one frame earlier with its own
    // "runtime is unavailable" message and the retired fallback is never
    // reached — the alternation below says so rather than hiding it. The
    // DISCRIMINATOR for sub-B is the source-shape pin below.
    expect(() => lowerIrFunctionToWasm(charCodeAtFunction("unattached"), lowerResolver())).toThrowError(
      /string\.char_code_at (has no prepared runtime provider|runtime is unavailable)/,
    );
  });

  it("accepts an already-attached provider, so the guard is not a blanket refusal", () => {
    let message = "";
    try {
      lowerIrFunctionToWasm(charCodeAtFunction("attached", true), lowerResolver());
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message).not.toMatch(/has no prepared runtime provider/);
  });
});

describe("#3526 F2-S7 string-char-code-at contract", () => {
  itAnswersAsNode([
    ["read", "export function read(s: string, i: number): number { return s.charCodeAt(i); }", { read: ["abc", 3] }],
    ["oob", `export function oob(): number { return "abc".charCodeAt(10); }`, { oob: [] }],
    [
      "cca all",
      `export function at(s: string, i: number): number { return s.charCodeAt(i); }
export function first(s: string): number { return s.charCodeAt(0); }
export function neg(s: string): number { return s.charCodeAt(-1); }
export function omit(s: string): number { return s.charCodeAt(); }`,
      { at: ["abc", 3], first: ["abc"], neg: ["abc"], omit: ["abc"] },
    ],
    [
      "still lowers charCodeAt on the linear backend, which ignores the frozen row",
      `export function read(s: string, i: number): number { return s.charCodeAt(i); }
export function first(s: string): number { return s.charCodeAt(0); }
export function oob(): number { return "abc".charCodeAt(10); }
export function clean(a: number, b: number): number { return a + b; }`,
      { read: ["abc", 3], first: ["abc"], oob: [], clean: [3, 3] },
    ],
    [
      "leaves the hoist/trusted arms byte-for-byte alone",
      `export function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}`,
      { hashStr: ["abc"] },
    ],
    [
      "leaves the hoist/trusted arms byte-for-byte alone (2)",
      `export function sum(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) { n = n + s.charCodeAt(i); }
  return n;
}`,
      { sum: ["abc"] },
    ],
  ]);
});
