// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a static RegExp pair (a literal, or `new RegExp` over string literals)
 * builds to (#7369 R1a). A lane's selector, resolvers and code generation ask
 * for one build, so none admits a pair another refuses: the Prepared path for
 * the engine's, the direct backend and the IR units compiled into it for the
 * numbered one (#8847), which refuses a repeated group name.
 */
import { type CompiledRegex, parseFlags, RegexUnsupportedError } from "./bytecode.js";
import {
  RE_FLAG_D,
  RE_FLAG_G,
  RE_FLAG_I,
  RE_FLAG_M,
  RE_FLAG_S,
  RE_FLAG_U,
  RE_FLAG_V,
  RE_FLAG_Y,
} from "../runtime/contracts/regexp-bytecode.js";
import { hostRegExpPattern } from "../shared/contracts/regexp-host-pattern.js";
import { compilePattern, RepeatTooLargeError } from "./compile.js";

// g/i/y from Phase 2a, m/s from 2c, d/u/v from 2d (#1911 — `d` does not
// change MATCHING semantics; the `.indices` result surface is #1914's lane;
// u/v code-point atoms resolve via compile-time host enumeration, Slice B).
const REGEXP_ENGINE_FLAGS =
  RE_FLAG_G | RE_FLAG_I | RE_FLAG_Y | RE_FLAG_M | RE_FLAG_S | RE_FLAG_D | RE_FLAG_U | RE_FLAG_V;

/**
 * Genuine (pattern, flags) SyntaxErrors vs. engine limitations (#1912).
 *
 * The compiler runs on a JS host whose `RegExp` constructor is a spec-exact
 * validity oracle: any pair the host rejects with a SyntaxError is invalid per
 * §22.2.3.2 and must throw a *runtime* SyntaxError when the compiled
 * `new RegExp(...)` evaluates — not fail the whole compile (test262's
 * S15.10.1/S15.10.2.15 families catch exactly this). Host-VALID patterns our
 * matcher can't handle stay compile-time narrowed refusals.
 */
export function staticRegExpPairSyntaxError(pattern: string, flags: string): string | null {
  try {
    // eslint-disable-next-line no-new
    new RegExp(hostRegExpPattern(pattern, flags), flags);
    return null;
  } catch (e) {
    if (e instanceof SyntaxError) return e.message;
    return e instanceof Error ? e.message : "Invalid regular expression";
  }
}

/** A static pair's build: the engine's program, or why the engine refuses the pair. */
export type StaticRegExpPairBuild = { readonly program: CompiledRegex } | { readonly refusal: string };

/**
 * Builds a static pair with the engine: its flags, then (u/v only) the host's
 * validity verdict, then the pattern. An error that is not one of the engine's
 * refusals propagates.
 */
export function compileStaticRegExpPair(pattern: string, flags: string): StaticRegExpPairBuild {
  return withEngineFlags(flags, (flagBits) => {
    // u/v mode is strict (no Annex B): a host-invalid pair must not ride a
    // lenient parser path (#1911 Slice B).
    if ((flagBits & (RE_FLAG_U | RE_FLAG_V)) !== 0) {
      const syntax = staticRegExpPairSyntaxError(pattern, flags);
      if (syntax !== null) return { refusal: `invalid u/v pattern: ${syntax}` };
    }
    return { program: compilePattern(pattern, flagBits) };
  });
}

/** Parses `flags`, refuses those the engine lacks, and turns the engine's refusal errors into a refusal. */
function withEngineFlags(flags: string, build: (flagBits: number) => StaticRegExpPairBuild): StaticRegExpPairBuild {
  try {
    const flagBits = parseFlags(flags);
    if ((flagBits & ~REGEXP_ENGINE_FLAGS) !== 0) return { refusal: `flags ${JSON.stringify(flags)} (#1539 Phase 2d)` };
    return build(flagBits);
  } catch (e) {
    if (e instanceof RegexUnsupportedError || e instanceof RepeatTooLargeError) return { refusal: e.message };
    throw e;
  }
}

/**
 * Whether the engine compiles the pair, silently: a `false` leaves no diagnostic behind. (#10082) Not a pair that
 * throws a SyntaxError when it evaluates, some of which the engine takes (`x{1}{1,}`).
 */
export function staticRegExpPairEngineCompiles(pattern: string, flags: string): boolean {
  return staticRegExpPairSyntaxError(pattern, flags) === null && builds(compileStaticRegExpPair, pattern, flags);
}

/** Whether `build` yields a program; any error, the engine's or a foreign one, counts as no. */
function builds(build: typeof compileStaticRegExpPair, pattern: string, flags: string): boolean {
  try {
    return "program" in build(pattern, flags);
  } catch {
    return false;
  }
}
