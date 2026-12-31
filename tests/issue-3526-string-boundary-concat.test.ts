// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #3526 F2-S5 — the string CONCATENATION seam moves under manifest authority.
//
// Two sub-migrations, one PR, the F2-S3 shape — with one structural first:
//
//  * **sub-A** puts `a + b` (and the `+=` builder append) under a frozen
//    `stringConcat` policy. The resolve-table arm that read `ctx.nativeStrings`
//    directly now reads `preparedStringConcatProvider`. What is new is that ONE
//    policy answers TWO features: the policy picks the AUTHORITY (host builtin
//    vs. native helper), and the instruction's `concatMode` — `immutable` for
//    `a + b`, `owned-append` for the #3744 builder-loop license — picks WHICH
//    helper on that authority. The host lane has no owned append builtin and
//    collapses both modes onto `wasm:js-string.concat`; that collapse is a
//    provider-ROW fact, stated by two host rows naming one capability, not a
//    policy fact.
//
//  * **sub-B** retires the emitter's no-provider fallback in `integration.ts`'s
//    WasmGC string runtime — the seam's SECOND un-governed `ctx.nativeStrings`
//    read, which carried its own private mode-to-helper mapping. Measured dead
//    before removal: a temporary throw in its place was reached ZERO times
//    across the 65-cell byte matrix (which stayed byte-identical WITH the throw
//    in) and 352 passing tests in 22 string suites.
//
// What this slice does NOT move, deliberately: the BATCHED many-arity family
// (`string.concat$arityN`, `env.__concat_N`, `ensureNativeBatchedConcat` and
// the pass selection that mints them) — that is F2-S6, and the CAT3/TPL pins
// in section (c) are its regression fence. Also out: `charCodeAt`,
// `string.const`, `stringMethodPlan`, and `src/ir/from-ast.ts`.

import { describe, expect, it } from "vitest";
import { irIntrinsicFuncRef } from "../src/ir/callable-bindings.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import * as intrinsics from "../src/ir/intrinsics.js";
import {
  EXTERNREF_PAIR_TO_REF_EXTERN_INTRINSIC_SIGNATURE,
  INTRINSIC_SIGNATURE_VERSION,
  type IntrinsicSignature,
} from "../src/ir/intrinsics.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../src/ir/lower.js";
import {
  asBlockId,
  asValueId,
  forEachInstrDeep,
  irVal,
  type IrFuncRef,
  type IrFunction,
  type IrInstr,
  type IrType,
} from "../src/ir/nodes.js";
import {
  BOOLEAN_BOUNDARY_POLICY_DISABLED,
  EXTERN_IS_UNDEFINED_POLICY_DISABLED,
  GENERATOR_NUMBER_BOX_POLICY_DISABLED,
  NUMBER_BOUNDARY_POLICY_DISABLED,
  RuntimeManifestBuilder,
  RuntimeManifestInvariantError,
  STRING_COMPARE_POLICY_DISABLED,
  STRING_CHAR_CODE_AT_POLICY_DISABLED,
  STRING_CONCAT_POLICY_DISABLED,
  STRING_CONST_POLICY_DISABLED,
  STRING_CONCAT_MANY_POLICY_DISABLED,
  STRING_CONCAT_RUNTIME_FEATURES,
  STRING_CONCAT_RUNTIME_PROVIDER_IDS,
  STRING_EQ_POLICY_DISABLED,
  STRING_LEN_POLICY_DISABLED,
  type RuntimeManifestPolicy,
  type StringConcatPolicy,
} from "../src/ir/runtime-manifest.js";
import { IR_STRING_CONCAT_FN, IR_STRING_CONCAT_OWNED_FN, type IrStringConcatMode } from "../src/ir/string-runtime.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const identities = createTestIrFunctionIdentityFactory("issue-3526-string-boundary-concat");
const STRING: IrType = { kind: "string" };

const HOST_CONCAT: StringConcatPolicy = { concat: "host" };
const NATIVE_CONCAT: StringConcatPolicy = { concat: "native" };

function instrsOf(fn: IrFunction): IrInstr[] {
  const found: IrInstr[] = [];
  const scan = (buffer: readonly IrInstr[]): void => {
    for (const root of buffer) forEachInstrDeep(root, (instr) => found.push(instr));
  };
  for (const block of fn.blocks) scan(block.instrs);
  for (const state of fn.asyncPlan?.states ?? []) scan(state.body);
  return found;
}

function policy(stringConcat: StringConcatPolicy): RuntimeManifestPolicy {
  return { target: "host", backend: "wasmgc", stringConcat };
}

/**
 * One hand-built owner carrying the exact `string.concat` instruction from-ast
 * emits for `a + b` (or, in `owned-append` mode, for a licensed `s += x`).
 * It carries no `intrinsic` instruction — which is why the demand has to be
 * requested at freeze even though the KIND exists.
 */
function concatFunction(name: string, mode?: IrStringConcatMode, provider?: IrFuncRef): IrFunction {
  const instr: IrInstr = {
    kind: "string.concat",
    lhs: asValueId(0),
    rhs: asValueId(1),
    result: asValueId(2),
    resultType: STRING,
    ...(mode ? { concatMode: mode } : {}),
    ...(provider ? { provider } : {}),
  } as unknown as IrInstr;
  return {
    unitId: identities.next(name).unitId,
    name,
    params: [
      { name: "a", type: STRING, value: asValueId(0) },
      { name: "b", type: STRING, value: asValueId(1) },
    ],
    resultTypes: [STRING],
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

function demandOf(mode: IrStringConcatMode): { readonly immutable: boolean; readonly owned: boolean } {
  return mode === "owned-append" ? { immutable: false, owned: true } : { immutable: true, owned: false };
}

function prepare(fn: IrFunction, stringConcat: StringConcatPolicy, mode: IrStringConcatMode = "immutable") {
  const prepared = prepareIrRuntimeManifest({
    functions: [fn],
    sourceFile: "/repo/string-concat.ts",
    policy: policy(stringConcat),
    stringConcatDemand: demandOf(mode),
  });
  if (!prepared) throw new Error("expected a non-empty runtime manifest");
  return prepared;
}

// --------------------------------------------------------------------------
// (a) contract — two feature rows, four providers, one new signature
// --------------------------------------------------------------------------

describe("#3526 F2-S5 string-concat contract", () => {
  it("adds TWO feature rows — one per concat mode", () => {
    // The catalogue's first seam with more than one feature. The producer
    // already maps `concatMode` onto one of two callable symbols; the features
    // mirror that mapping so the frozen manifest can say which of the two
    // helpers a module actually needs.
    expect([...STRING_CONCAT_RUNTIME_FEATURES]).toEqual(["js.string.concat", "js.string.concat.owned"]);
  });

  it("mints ONE new signature, and it is the only one whose result is a non-null ref extern", () => {
    expect(EXTERNREF_PAIR_TO_REF_EXTERN_INTRINSIC_SIGNATURE.version).toBe(INTRINSIC_SIGNATURE_VERSION);
    expect(EXTERNREF_PAIR_TO_REF_EXTERN_INTRINSIC_SIGNATURE.params).toEqual([
      irVal({ kind: "externref" }),
      irVal({ kind: "externref" }),
    ]);
    expect(EXTERNREF_PAIR_TO_REF_EXTERN_INTRINSIC_SIGNATURE.result).toEqual(irVal({ kind: "ref_extern" }));
    // No existing signature carries that result — which is exactly why this
    // seam could not reuse one the way `string.len` reused F1-S4's. The pin
    // mirrors the schema suite's "only concat uses ref_extern" capability fence
    // one level up, at the signature catalogue.
    const named = Object.entries(intrinsics as Record<string, unknown>).filter(
      ([name, value]) =>
        name.endsWith("_INTRINSIC_SIGNATURE") && typeof value === "object" && value !== null && "result" in value,
    ) as Array<[string, IntrinsicSignature]>;
    const refExtern = named
      .filter(([, signature]) => JSON.stringify(signature.result).includes('"ref_extern"'))
      .map(([name]) => name);
    expect(refExtern).toEqual(["EXTERNREF_PAIR_TO_REF_EXTERN_INTRINSIC_SIGNATURE"]);
  });

  it("is FOUR-armed at the provider level — two authorities times two modes", () => {
    expect([...STRING_CONCAT_RUNTIME_PROVIDER_IDS]).toEqual([
      "host.js.string.concat",
      "host.js.string.concat.owned",
      "native.js.string.concat",
      "native.js.string.concat.owned",
    ]);
  });

  it("carries NO intrinsic instruction — the demand is requested at freeze, per mode", () => {
    const fn = concatFunction("noIntrinsic");
    expect(instrsOf(fn).some((instr) => instr.kind === "intrinsic")).toBe(false);
    expect(instrsOf(fn).some((instr) => instr.kind === "string.concat")).toBe(true);
    // Without the demand an `a + b`-only module freezes NO manifest at all.
    expect(
      prepareIrRuntimeManifest({
        functions: [fn],
        sourceFile: "/repo/string-concat.ts",
        policy: policy(HOST_CONCAT),
      }),
    ).toBeUndefined();
    // With it, exactly the mode's row — never both.
    expect(prepare(fn, HOST_CONCAT).manifest.features).toEqual(["js.string.concat"]);
    expect(prepare(concatFunction("owned"), HOST_CONCAT, "owned-append").manifest.features).toEqual([
      "js.string.concat.owned",
    ]);
    // A builder loop that also concatenates freezes BOTH.
    const both = prepareIrRuntimeManifest({
      functions: [concatFunction("bothImmutable"), concatFunction("bothOwned", "owned-append")],
      sourceFile: "/repo/string-concat.ts",
      policy: policy(HOST_CONCAT),
      stringConcatDemand: { immutable: true, owned: true },
    });
    expect(both?.manifest.features).toEqual(["js.string.concat", "js.string.concat.owned"]);
  });
});

// --------------------------------------------------------------------------
// (b) provider policy — both arms, both modes, the refusal, and the defaults
// --------------------------------------------------------------------------

describe("#3526 F2-S5 provider policy", () => {
  it("refuses the arm its caller resolved to unsupported, naming the feature and the policy", () => {
    for (const mode of ["immutable", "owned-append"] as const) {
      expect(() => prepare(concatFunction(`refused-${mode}`, mode), STRING_CONCAT_POLICY_DISABLED, mode)).toThrowError(
        expect.objectContaining<RuntimeManifestInvariantError>({ code: "provider-target-unavailable" }),
      );
    }
    expect(() => prepare(concatFunction("refusedText"), STRING_CONCAT_POLICY_DISABLED)).toThrowError(
      /js\.string\.concat is unavailable under string-concat policy concat=unsupported/,
    );
    expect(() =>
      prepare(concatFunction("refusedOwnedText", "owned-append"), STRING_CONCAT_POLICY_DISABLED, "owned-append"),
    ).toThrowError(/js\.string\.concat\.owned is unavailable under string-concat policy concat=unsupported/);
  });

  it("defaults an omitted policy closed and publishes the resolved decision", () => {
    const builder = new RuntimeManifestBuilder({ target: "host", backend: "wasmgc" });
    builder.requestFeature("math.sqrt");
    const frozen = builder.freeze();
    expect(frozen.policy.stringConcat).toEqual(STRING_CONCAT_POLICY_DISABLED);
    expect(frozen.policy.stringCharCodeAt).toEqual(STRING_CHAR_CODE_AT_POLICY_DISABLED);
    // EIGHT independent policies now, not one widened field.
    expect(frozen.policy.numberBoundary).toEqual(NUMBER_BOUNDARY_POLICY_DISABLED);
    expect(frozen.policy.booleanBoundary).toEqual(BOOLEAN_BOUNDARY_POLICY_DISABLED);
    expect(frozen.policy.externIsUndefined).toEqual(EXTERN_IS_UNDEFINED_POLICY_DISABLED);
    expect(frozen.policy.generatorNumberBox).toEqual(GENERATOR_NUMBER_BOX_POLICY_DISABLED);
    expect(frozen.policy.stringCompare).toEqual(STRING_COMPARE_POLICY_DISABLED);
    expect(frozen.policy.stringEq).toEqual(STRING_EQ_POLICY_DISABLED);
    expect(frozen.policy.stringLen).toEqual(STRING_LEN_POLICY_DISABLED);
    // (#3526 F2-S6) NINE now: the batched many-arity pass policy is a
    // sibling of the concatenation policy, not a field on it.
    expect(frozen.policy.stringConcatMany).toEqual(STRING_CONCAT_MANY_POLICY_DISABLED);
    // (#3526 F2-S8) …and family 2's last: the literal-storage seam.
    expect(frozen.policy.stringConst).toEqual(STRING_CONST_POLICY_DISABLED);
  });

  it("resolves independently of the eq, the len, the compare, and every family-1 arm", () => {
    // The four family-2 policies are SIBLINGS. A disabled eq, len or compare
    // must not drag the concatenation down with it.
    const prepared = prepareIrRuntimeManifest({
      functions: [concatFunction("independent")],
      sourceFile: "/repo/string-concat.ts",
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
        stringConcat: NATIVE_CONCAT,
      },
      stringConcatDemand: { immutable: true, owned: false },
    });
    expect(prepared?.manifest.providers.map((provider) => provider.id)).toEqual(["native.js.string.concat"]);
  });

  it("adds no row when nothing concatenates", () => {
    const compareOnly = new RuntimeManifestBuilder({
      target: "host",
      backend: "wasmgc",
      stringCompare: { compare: "host" },
      stringConcat: HOST_CONCAT,
    });
    compareOnly.requestFeature("js.string.compare");
    const frozen = compareOnly.freeze();
    expect(frozen.features).toEqual(["js.string.compare"]);
    expect(frozen.hostCapabilities).toEqual(["string.compare"]);
    expect(frozen.hostCapabilities).not.toContain("string.concat");
  });
});

// --------------------------------------------------------------------------
// (e) sub-B — the string.concat emitter has ONE authority
// --------------------------------------------------------------------------

describe("#3526 F2-S5 string.concat has ONE emit authority", () => {
  it("refuses to lower an unattached string.concat instead of re-deciding the lane", () => {
    // Honest scope, the F2-S3/F2-S4 disclosure repeated because it applies
    // verbatim: this pin holds on BOTH trees and is deliberately NOT the
    // non-vacuity signal for the retirement. A hand-built resolver carries no
    // string runtime, so `NeutralEmitter` refuses one frame earlier with its own
    // "runtime is unavailable" message and the retired fallback is never
    // reached — the alternation below says so rather than hiding it. The
    // DISCRIMINATOR for sub-B is the source-shape pin at the end of this
    // section (measured: reverting only the retirement fails exactly that one).
    const resolver: IrLowerResolver = {
      resolveFunc: () => 0,
      resolveGlobal: () => 0,
      resolveType: () => 0,
      resolveString: () => ({ kind: "ref", typeIdx: 3 }),
    } as unknown as IrLowerResolver;
    expect(() => lowerIrFunctionToWasm(concatFunction("unattached"), resolver)).toThrowError(
      /string\.concat (has no prepared runtime provider|runtime is unavailable)/,
    );
  });

  it("accepts an already-attached provider in EITHER mode, so the guard is not a blanket refusal", () => {
    const resolver: IrLowerResolver = {
      resolveFunc: () => 0,
      resolveGlobal: () => 0,
      resolveType: () => 0,
      resolveString: () => ({ kind: "ref", typeIdx: 3 }),
    } as unknown as IrLowerResolver;
    for (const [mode, symbol] of [
      ["immutable", IR_STRING_CONCAT_FN],
      ["owned-append", IR_STRING_CONCAT_OWNED_FN],
    ] as const) {
      let message = "";
      try {
        lowerIrFunctionToWasm(concatFunction(`attached-${mode}`, mode, irIntrinsicFuncRef(symbol)), resolver);
      } catch (error) {
        message = String((error as Error).message);
      }
      expect(message).not.toMatch(/has no prepared runtime provider/);
    }
  });
});

describe("#3526 F2-S5 string-concat contract", () => {
  itAnswersAsNode([
    ["cat", "export function cat(a: string, b: string): string { return a + b; }", { cat: ["abc", "abc"] }],
    [
      "append",
      `export function build(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) { s += "x"; }
  return s;
}`,
      { build: [3] },
    ],
    [
      "concat all",
      `export function cat(a: string, b: string): string { return a + b; }
export function build(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) { s += "x"; }
  return s;
}
export function tpl(a: string): string { return \`\${a}!\`; }`,
      { cat: ["abc", "abc"], build: [3], tpl: ["abc"] },
    ],
    [
      "still lowers BOTH modes on the linear backend, which ignores the provider",
      `export function cat(a: string, b: string): string { return a + b; }
export function build(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) { s += "x"; }
  return s;
}
export function clean(a: number, b: number): number { return a + b; }`,
      { cat: ["abc", "abc"], build: [3], clean: [3, 3] },
    ],
  ]);
});
