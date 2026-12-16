// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8057 slice 1) Strings across the standalone export boundary, for the
 * equivalence harness.
 *
 * A standalone module has no JS string bridge: `__str_from_extern` /
 * `__str_to_extern` need the `wasm:js-string` imports, so the value adapter
 * (`wrapCompiledExports`) can neither pass a JS string in nor read a native
 * string out. The harness carries text through the module itself, with zero
 * imports:
 *
 *   - out: `__exn_render_prepare` / `__exn_render_char`, the host-free text
 *     readback the standalone test262 runner uses for thrown payloads
 *     (`__any_to_string`, then one code unit per call);
 *   - in: appended harness exports that build a native string one code unit
 *     at a time.
 *
 * A `dynamic` (`any`) result is read raw: a native string is rendered, any
 * other value goes back through the adapter (`_echo`). Its arguments reach
 * the raw export the same way the adapter would pass them (`_hold` / `_held`).
 *
 * The prelude is appended only to a module whose exports take or return a
 * `string` or `dynamic` value, so every other build is the plain standalone
 * output.
 */
import type { CompileResult } from "../../src/index.js";

const BRIDGE = "__js2wasm_eq_text";

/** Its `throw` gives the module the `$exc` tag the render pair needs. */
const PRELUDE = `
let ${BRIDGE} = "";
let ${BRIDGE}_slot: any = undefined;
export function ${BRIDGE}_reset(): void { ${BRIDGE} = ""; }
export function ${BRIDGE}_push(code: number): void { ${BRIDGE} += String.fromCharCode(code); }
export function ${BRIDGE}_take(): string { return ${BRIDGE}; }
export function ${BRIDGE}_is(value: any): number { return typeof value === "string" ? 1 : 0; }
export function ${BRIDGE}_echo(value: any): any { return value; }
export function ${BRIDGE}_hold(value: any): void { ${BRIDGE}_slot = value; }
export function ${BRIDGE}_held(): any { return ${BRIDGE}_slot; }
export function ${BRIDGE}_rethrow(): void { throw ${BRIDGE}_slot; }
export function ${BRIDGE}_anchor(): void { throw 0; }
`;

type Signature = NonNullable<CompileResult["exportSignatures"]>[string];
type Exports = Record<string, (...args: unknown[]) => unknown>;

function userSignatures(result: CompileResult): [string, Signature][] {
  return Object.entries(result.exportSignatures ?? {}).filter(([name]) => !name.startsWith(BRIDGE));
}

const TEXT_KINDS: readonly string[] = ["string", "dynamic"];
const carriesText = (signature: Signature): boolean =>
  TEXT_KINDS.includes(signature.result) || signature.params.some((kind) => TEXT_KINDS.includes(kind));

/** The prelude with its type annotations stripped, for a JavaScript entry. */
const PRELUDE_JS = PRELUDE.replace(/: (?:void|any|number|string)\b/g, "");

/**
 * The prelude a successful build needs appended to its entry source (in the
 * entry's own language), or `undefined` when no text can cross its boundary.
 */
export function textBridgePrelude(result: CompileResult, entryName = ""): string | undefined {
  if (!result.success) return undefined;
  if (!userSignatures(result).some(([, signature]) => carriesText(signature))) return undefined;
  return /\.[cm]?js$/.test(entryName) ? PRELUDE_JS : PRELUDE;
}

/** A diagnostic the prelude itself raised (its throwing anchor's IR fallback), not one of the source under test. */
export const isTextBridgeDiagnostic = (message: string): boolean => message.includes(BRIDGE);

class TextBridge {
  constructor(
    private readonly raw: Exports,
    private readonly adapted: Record<string, Function>,
  ) {}

  private call(suffix: string, ...args: unknown[]): unknown {
    return this.raw[`${BRIDGE}_${suffix}`]!(...args);
  }

  toNative(text: string): unknown {
    this.call("reset");
    for (let i = 0; i < text.length; i++) this.call("push", text.charCodeAt(i));
    return this.call("take");
  }

  /** The native value the adapter would pass for `value` in a `dynamic` slot. */
  toNativeDynamic(value: unknown): unknown {
    if (typeof value === "string") return this.toNative(value);
    this.adapted[`${BRIDGE}_hold`]!(value);
    return this.call("held");
  }

  fromNative(value: unknown): string | null {
    const length = this.raw.__exn_render_prepare!(value) as number;
    if (length < 0) return null;
    let text = "";
    for (let i = 0; i < length; i++) text += String.fromCharCode(this.raw.__exn_render_char!(i) as number);
    return text;
  }

  fromNativeDynamic(value: unknown): unknown {
    return this.call("is", value) === 1 ? this.fromNative(value) : this.adapted[`${BRIDGE}_echo`]!(value);
  }

  /** Call a raw export; a module exception reaches JS the way the adapter raises it. */
  invokeRaw(name: string, args: unknown[]): unknown {
    try {
      return this.raw[name]!(...args);
    } catch (error) {
      const tag = this.raw.__exn_tag as unknown as WebAssembly.Tag | undefined;
      if (!tag || !(error instanceof WebAssembly.Exception) || !error.is(tag)) throw error;
      this.call("hold", error.getArg(tag, 0));
      return this.adapted[`${BRIDGE}_rethrow`]!();
    }
  }
}

/**
 * Replace each export that takes or returns a `string` or `dynamic` value with
 * one that converts at the boundary. Without a text or dynamic result the
 * adapter's own export still runs, so its Boolean and error marshalling apply.
 */
export function withTextBridge(
  result: CompileResult,
  instance: WebAssembly.Instance,
  adapted: Record<string, Function>,
): Record<string, Function> {
  const raw = instance.exports as Exports;
  if (typeof raw[`${BRIDGE}_take`] !== "function") return adapted;
  const bridge = new TextBridge(raw, adapted);
  for (const [name, signature] of userSignatures(result)) {
    if (!carriesText(signature) || typeof raw[name] !== "function") continue;
    const viaAdapter = adapted[name]!;
    if (signature.result === "string" || signature.result === "dynamic") {
      const read = signature.result === "string" ? bridge.fromNative : bridge.fromNativeDynamic;
      adapted[name] = (...args: unknown[]) => {
        const native = args.map((arg, index) => {
          const kind = signature.params[index];
          if (kind === "dynamic") return bridge.toNativeDynamic(arg);
          return kind === "string" && typeof arg === "string" ? bridge.toNative(arg) : arg;
        });
        return read.call(bridge, bridge.invokeRaw(name, native));
      };
    } else {
      adapted[name] = (...args: unknown[]) =>
        viaAdapter(
          ...args.map((arg, index) =>
            TEXT_KINDS.includes(signature.params[index]!) && typeof arg === "string" ? bridge.toNative(arg) : arg,
          ),
        );
    }
  }
  return adapted;
}
