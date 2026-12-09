// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #1911 Slice B — u/v code-point semantics via compile-time host enumeration.
 *
 * The pure-WasmGC matcher works on UTF-16 code units. Code-point-mode (`u`/`v`)
 * class atoms — `[...]` classes, `\p{…}`/`\P{…}` property escapes, dot, and
 * case-insensitive single characters — are resolved AT COMPILE TIME into
 * sorted code-point range sets. The compiler stores those compact tables in
 * `CPCLASS` bytecode; each VM reconstructs one forward or reverse Unicode code
 * point before testing membership.
 *
 * The RANGE SETS come from the compile-time host `RegExp` — the compiler runs
 * on Node, whose engine carries the full Unicode property tables and case
 * folding the spec requires (§22.2.2.9 Canonicalize, UTS#18). The class
 * source is matched with `g`+`u`/`v` flags against a one-time string of every
 * non-surrogate code point; lone surrogates are probed individually. This is
 * the same "host as spec oracle" pattern as #1912's SyntaxError lowering: the
 * host participates only at COMPILE time — the emitted module stays pure Wasm
 * with zero host imports and no runtime tables.
 *
 * `\q{…}` string disjunctions (v mode) can match multi-code-point strings and
 * are refused before enumeration.
 */
import { RegexUnsupportedError } from "./bytecode.js";

import { hostUnicodeClassRanges, type CpRanges } from "../shared/contracts/regexp-unicode-ranges.js";
export type { CpRanges } from "../shared/contracts/regexp-unicode-ranges.js";

/** Resolve character classes with the compiler host's Unicode tables, preserving the RegExp compiler's refusal type. */
export function enumerateClassRanges(source: string, flags: string): CpRanges {
  return hostUnicodeClassRanges(source, flags, (reason) => new RegexUnsupportedError(reason));
}

/**
 * Parse the body of a v-mode `\q{…}` string disjunction (§22.2.1
 * ClassStringDisjunction) into its `|`-separated operands, each resolved to its
 * sequence of code points. `qBody` is the text BETWEEN the braces (the caller
 * has already stripped `\q{` and the closing `}`).
 *
 * Each operand is a `ClassString` = a list of `ClassSetCharacter`s. Inside the
 * disjunction the only structural metacharacters are `|` (operand separator)
 * and `\` (escape); every other source character — including `.`, `*`, `(`,
 * `[`, `{` — is a LITERAL code point. The empty operand (`\q{}` or an empty arm
 * of `\q{|a}`) yields a zero-length code-point array (matches the empty
 * string).
 *
 * Returns one `number[]` (code points) per operand. Throws
 * `RegexUnsupportedError` on a malformed escape so the caller's refusal stays
 * loud rather than emitting a wrong node.
 */
export function parseStringDisjunction(qBody: string): number[][] {
  const operands: number[][] = [];
  let cur: number[] = [];
  let i = 0;
  const cps = Array.from(qBody); // iterate by code point (astral-safe)

  const bail = (msg: string): never => {
    throw new RegexUnsupportedError(`\\q{…} string disjunction: ${msg}`);
  };

  while (i < cps.length) {
    const ch = cps[i]!;
    if (ch === "|") {
      operands.push(cur);
      cur = [];
      i++;
      continue;
    }
    if (ch === "\\") {
      i++;
      if (i >= cps.length) bail("trailing escape");
      const e = cps[i]!;
      i++;
      switch (e) {
        case "n":
          cur.push(0x0a);
          break;
        case "r":
          cur.push(0x0d);
          break;
        case "t":
          cur.push(0x09);
          break;
        case "f":
          cur.push(0x0c);
          break;
        case "v":
          cur.push(0x0b);
          break;
        case "b":
          // Inside `\q{…}`, `\b` is U+0008 BACKSPACE (§22.2.1), NOT a word
          // boundary — a ClassString has no assertions.
          cur.push(0x08);
          break;
        case "0":
          // `\0` is NUL only when not followed by a decimal digit (strict
          // v-mode has no legacy octal). `\0` + digit is a host SyntaxError
          // (pre-validated at the literal site) — refuse to be safe.
          if (i < cps.length && cps[i]! >= "0" && cps[i]! <= "9") bail("legacy octal escape");
          cur.push(0x00);
          break;
        case "x": {
          const hex = (cps[i] ?? "") + (cps[i + 1] ?? "");
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) bail("bad \\x escape");
          cur.push(parseInt(hex, 16));
          i += 2;
          break;
        }
        case "u": {
          if (cps[i] === "{") {
            // `\u{H…}` code-point escape.
            let j = i + 1;
            let hex = "";
            while (j < cps.length && cps[j] !== "}") hex += cps[j++];
            if (cps[j] !== "}" || !/^[0-9a-fA-F]+$/.test(hex)) bail("bad \\u{…} escape");
            const cp = parseInt(hex, 16);
            if (cp > 0x10ffff) bail("\\u{…} out of range");
            cur.push(cp);
            i = j + 1;
          } else {
            const hex = (cps[i] ?? "") + (cps[i + 1] ?? "") + (cps[i + 2] ?? "") + (cps[i + 3] ?? "");
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) bail("bad \\u escape");
            let cp = parseInt(hex, 16);
            i += 4;
            // A lead-surrogate escape immediately followed by a trail-surrogate
            // escape forms one astral code point (§22.2.1 v-mode).
            if (cp >= 0xd800 && cp <= 0xdbff && cps[i] === "\\" && cps[i + 1] === "u" && cps[i + 2] !== "{") {
              const thex = (cps[i + 2] ?? "") + (cps[i + 3] ?? "") + (cps[i + 4] ?? "") + (cps[i + 5] ?? "");
              if (/^[0-9a-fA-F]{4}$/.test(thex)) {
                const trail = parseInt(thex, 16);
                if (trail >= 0xdc00 && trail <= 0xdfff) {
                  cp = 0x10000 + ((cp - 0xd800) << 10) + (trail - 0xdc00);
                  i += 6;
                }
              }
            }
            cur.push(cp);
          }
          break;
        }
        case "c": {
          // ControlLetter escape \cA–\cZ / \ca–\cz.
          const l = cps[i];
          if (l !== undefined && ((l >= "A" && l <= "Z") || (l >= "a" && l <= "z"))) {
            cur.push(l.charCodeAt(0) % 32);
            i++;
          } else {
            bail("\\c without a control letter");
          }
          break;
        }
        default:
          // CharacterEscape / ClassSetReservedPunctuator / identity escape —
          // the escaped character itself (covers `\\`, `\|`, `\}`, `\q`, `\-`,
          // `\&`, etc., per §22.2.1 ClassSetCharacter).
          cur.push(e.codePointAt(0)!);
          break;
      }
      continue;
    }
    // An unescaped `}` cannot appear (the caller stripped the closing brace);
    // a stray one means a malformed body — refuse loudly rather than guess.
    if (ch === "}") bail("unexpected '}' in disjunction body");
    cur.push(ch.codePointAt(0)!);
    i++;
  }
  operands.push(cur);
  return operands;
}

/** Code-point ranges for `.` in u/v mode (static — no host needed). */
export function dotCpRanges(dotAll: boolean): CpRanges {
  if (dotAll) return [[0, 0x10ffff]];
  // All code points minus LineTerminator (§12.3): \n \r U+2028 U+2029.
  return [
    [0, 0x09],
    [0x0b, 0x0c],
    [0x0e, 0x2027],
    [0x202a, 0x10ffff],
  ];
}

/** Escape a code point as a class-safe `\u{…}` source fragment. */
export function codePointSource(cp: number): string {
  return `\\u{${cp.toString(16)}}`;
}
