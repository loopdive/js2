// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8903) The native body of `RegExp.escape` (§22.2.5.1) on a primitive string: a pattern that matches the string
 * literally wherever it is inserted.
 *
 * - A first character that is an ASCII letter or digit becomes `\xHH`: it could end an escape written before it.
 * - A SyntaxCharacter or `/` takes a backslash; tab, line feed, vertical tab, form feed and carriage return become
 *   their letter escapes.
 * - Other punctuators, white space, line terminators and unpaired surrogates become `\xHH`, or `\uHHHH` from 0x100.
 * - Anything else is copied, a surrogate pair whole.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { equals, i32Const, i32If, ifEmpty, inRangeInstrs, localGet, shifted } from "./emit-idioms.js";
import { C_LC_A, hexDigitCodeUnit, isWsBody } from "./string-number-grammar.js";
import {
  ALPHANUMERIC,
  type CodeUnitSet,
  inCodeUnitSet,
  stringScan,
  type StringScanBindings,
  type StringScanDefinition,
} from "./string-scan.js";

const codeUnit = (character: string): number => character.charCodeAt(0);
const unitsOf = (characters: string): CodeUnitSet => [...characters].map(codeUnit);
/** §22.2.1 SyntaxCharacter, and the solidus. */
const BACKSLASHED = unitsOf("^$\\.*+?()[]{}|/");
const OTHER_PUNCTUATORS = unitsOf(",-=<>#&!%:;@~'`\"");
/** Table 64's control escapes, from the tab on. */
const [TAB, CARRIAGE_RETURN] = [0x09, 0x0d];
const CONTROL_LETTERS = [..."tnvfr"].map(codeUnit);

export function buildRegExpEscapeDefinition(bindings: StringScanBindings): StringScanDefinition {
  const scan = stringScan(bindings, {});
  const { c, n } = scan.at;
  const escaped = (...units: readonly NeutralInstr[][]): NeutralInstr[] =>
    [[i32Const(codeUnit("\\"))], ...units].flatMap(scan.put);
  const hex = (shift: number): NeutralInstr[] => hexDigitCodeUnit(shifted(c, shift, 0xf), C_LC_A);
  const byte = escaped([i32Const(codeUnit("x"))], hex(4), hex(0));
  const unit = escaped([i32Const(codeUnit("u"))], hex(12), hex(8), hex(4), hex(0));
  const controlLetter = CONTROL_LETTERS.reduceRight<NeutralInstr[]>(
    (otherwise, letter, index) =>
      otherwise.length === 0 ? [i32Const(letter)] : [...equals(c, TAB + index), i32If([i32Const(letter)], otherwise)],
    [],
  );
  return {
    locals: scan.locals,
    body: [
      // Every code unit may become the six of `\uHHHH`.
      ...scan.prelude([i32Const(6), { op: "i32.mul" }]),
      ...scan.loop([
        // Nothing written yet: the first character.
        localGet(n),
        { op: "i32.eqz" },
        i32If(inCodeUnitSet(c, ALPHANUMERIC), [i32Const(0)]),
        ifEmpty(byte, [
          ...inCodeUnitSet(c, BACKSLASHED),
          ifEmpty(escaped([localGet(c)]), [
            ...inRangeInstrs([localGet(c)], TAB, CARRIAGE_RETURN),
            ifEmpty(escaped(controlLetter), [
              ...inCodeUnitSet(c, OTHER_PUNCTUATORS),
              ...isWsBody(c),
              { op: "i32.or" },
              ifEmpty(
                [localGet(c), i32Const(0x100), { op: "i32.lt_u" }, ifEmpty(byte, unit)],
                scan.bySurrogate(unit, scan.put([localGet(c)])),
              ),
            ]),
          ]),
        ]),
      ]),
      ...scan.answer(),
    ],
  };
}
