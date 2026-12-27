// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Extracted verbatim from src/runtime.ts (#3103) — Annex B legacy RegExp static
// state (RegExp.$1..$9 / $_ / $& etc.) plus the String.prototype symbol-method
// reroute for primitive search values (#3095). Pure move, host-side only;
// emits zero Wasm. No logic change.

// (#1333) Annex B §B.2.2 — legacy RegExp static-property slots on %RegExp%.
// Updated after every successful RegExpBuiltinExec (intercepted in the
// `extern_class` method handler + `__extern_method_call` + `string_method`
// branches). Read via the getters installed by _installLegacyRegExpAccessors.
export type LegacyRegExpState = {
  input: string;
  lastMatch: string;
  lastParen: string;
  leftContext: string;
  rightContext: string;
  parens: string[];
};
const _legacyRegExpState: LegacyRegExpState = {
  input: "",
  lastMatch: "",
  lastParen: "",
  leftContext: "",
  rightContext: "",
  parens: ["", "", "", "", "", "", "", "", ""],
};
const _legacyRegExpInstalledOn: WeakSet<object> = new WeakSet();

export function _makeLegacyRegExpState(): LegacyRegExpState {
  return { input: "", lastMatch: "", lastParen: "", leftContext: "", rightContext: "", parens: new Array(9).fill("") };
}

// #1933 — update the legacy RegExp static state. `state` is the per-instance
// slot (threaded from `instanceState.legacyRegExpState`); falls back to the
// shared module-level slot for legacy callers without an instanceState.
export function _updateLegacyRegExpState(
  input: string,
  m: RegExpExecArray | RegExpMatchArray | null,
  state: LegacyRegExpState = _legacyRegExpState,
): void {
  if (m == null) return;
  const idx = m.index ?? 0;
  const matchStr = m[0] ?? "";
  state.input = input;
  state.lastMatch = matchStr;
  state.leftContext = input.substring(0, idx);
  state.rightContext = input.substring(idx + matchStr.length);
  let lastNonEmptyParen = "";
  for (let i = 0; i < 9; i++) {
    const cap = m[i + 1];
    const v = cap == null ? "" : String(cap);
    state.parens[i] = v;
    if (cap != null) lastNonEmptyParen = v;
  }
  state.lastParen = lastNonEmptyParen;
}

export function _installLegacyRegExpAccessors(C: unknown, state: LegacyRegExpState = _legacyRegExpState): void {
  if (C == null || (typeof C !== "function" && typeof C !== "object")) return;
  if (_legacyRegExpInstalledOn.has(C as object)) return;
  _legacyRegExpInstalledOn.add(C as object);
  // #1933 — the accessors read/write the per-instance `state` (threaded from
  // instanceState), so `RegExp.$1`/`$_` etc. don't cross instances.
  type Slot = readonly [string, readonly string[], () => string, ((v: unknown) => void)?];
  const slots: Slot[] = [
    [
      "input",
      ["$_"],
      () => state.input,
      (v) => {
        state.input = String(v);
      },
    ],
    ["lastMatch", ["$&"], () => state.lastMatch],
    ["lastParen", ["$+"], () => state.lastParen],
    ["leftContext", ["$`"], () => state.leftContext],
    ["rightContext", ["$'"], () => state.rightContext],
  ];
  for (const [name, aliases, getter, setter] of slots) {
    // (#1333) Note: `set` must be explicitly `undefined` for read-only slots.
    // Per ES §10.1.6.3 OrdinaryDefineOwnProperty, an absent field in the
    // descriptor preserves the current value, so V8's pre-existing native
    // setter would leak through. Spec mandates `set: undefined` for the
    // read-only legacy accessors (lastMatch/lastParen/leftContext/rightContext
    // and $1-$9) — see annexB/legacy-accessors/*/prop-desc.js.
    const desc: PropertyDescriptor = setter
      ? {
          get(this: unknown) {
            if (this !== C) throw new TypeError(`RegExp.${name} getter requires the RegExp constructor as this`);
            return getter();
          },
          set(this: unknown, v: unknown) {
            if (this !== C) throw new TypeError(`RegExp.${name} setter requires the RegExp constructor as this`);
            setter(v);
          },
          enumerable: false,
          configurable: true,
        }
      : {
          get(this: unknown) {
            if (this !== C) throw new TypeError(`RegExp.${name} getter requires the RegExp constructor as this`);
            return getter();
          },
          set: undefined,
          enumerable: false,
          configurable: true,
        };
    try {
      Object.defineProperty(C, name, desc);
      for (const alias of aliases) Object.defineProperty(C, alias, desc);
    } catch {
      // Slot non-configurable on this host — leave native annexB in place.
    }
  }
  for (let i = 1; i <= 9; i++) {
    const idx = i - 1;
    try {
      Object.defineProperty(C, `$${i}`, {
        get(this: unknown) {
          if (this !== C) throw new TypeError(`RegExp.$${i} getter requires the RegExp constructor as this`);
          return state.parens[idx];
        },
        set: undefined,
        enumerable: false,
        configurable: true,
      });
    } catch {
      // ignore
    }
  }
}
