// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How a program stopped on the Prepared path, as row fields: the refusal of a failed compile and the abort behind a
 * run-time trap. Shared by the Prepared census (`prepared-census.mts`) and the runner of Node's own tests
 * (`scripts/node-tests/run.mts`).
 */
import { abortSiteOf, isWasmTrap, wasmErrorSite } from "../lib/wasm-exn-render.mjs";
import type { Entry } from "./prepared-toolchain.mts";

type CompileResult = Awaited<ReturnType<Entry["compile"]>>;

const DETAIL_CAP = 600;
/** (#7486) The site-naming run-time abort's helper: the innermost frame of every trap at a site. */
const SITE_HELPER = "__js_value_unsupported_at";

interface Gap {
  readonly code?: string;
  readonly stage?: string;
  readonly detail?: string;
  readonly location?: { readonly line?: number };
}

/** Why the path refused to compile: its first gap, else the first error-severity diagnostic. */
export function refusalOf(entry: Entry, result: CompileResult) {
  const failure = entry.requiredPreparedFailure(result);
  if (failure?.kind === "unsupported") {
    const gap = failure.failure as Gap;
    return {
      phase: failure.phase,
      code: gap.code,
      stage: gap.stage,
      detail: gap.detail?.slice(0, DETAIL_CAP),
      line: gap.location?.line,
    };
  }
  // Otherwise the first error-severity diagnostic is the gap; the failure kind says which layer refused.
  const first = result.errors.find((error) => error.severity === "error");
  return {
    phase: failure?.kind ?? (entry.requiredPreparedFrontendFailure(result) ? "frontend" : "errors"),
    detail: (first?.message ?? JSON.stringify(failure) ?? "compile failed").slice(0, DETAIL_CAP),
    line: first?.line,
  };
}

/**
 * Where a run-time trap fired: the innermost Wasm frame's function name and the abort it was: (#7486) a run-time
 * abort site, with the function it was legalized in and the first frame past the abort's helper (`siteFrame`: that
 * function, or a copy the middle end made of it), or the abort body (#7354 U) of the innermost frame's function. Only
 * a Wasm trap counts; a host error (a stack-overflow `RangeError`) is not attributed to the frame it happened in.
 */
export function trapOf(
  entry: Entry,
  result: CompileResult,
  instance: WebAssembly.Instance | undefined,
  error: unknown,
) {
  if (!isWasmTrap(error)) return {};
  const site = abortSiteOf(instance, entry.requiredPreparedAbortSites?.(result));
  const { frames, aborted } = wasmErrorSite(error, entry.requiredPreparedAbortBodies?.(result) ?? [], site);
  if (frames.length === 0) return {};
  return {
    trapFrame: frames[0],
    ...(site ? { siteFrame: frames.find((frame) => frame !== SITE_HELPER) } : {}),
    ...(aborted
      ? {
          abort: {
            code: aborted.code,
            name: aborted.name,
            detail: aborted.detail.slice(0, DETAIL_CAP),
          },
        }
      : {}),
  };
}
