// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { JsonParseBindings } from "./json-parse-bodies.js";
import { JSON_PARSE_ERRORS, literalEscape } from "./json-parse-errors.js";
const i32: ValType = { kind: "i32" };
const S_P = 0; // anyref
const S_PS = 1; // ref $JsonP
const S_DATA = 2; // ref $strData (input)
const S_POS = 3; // i32
const S_END = 4; // i32
const S_START = 5; // i32 span start (after '"')
const S_RAWEND = 6; // i32 closing '"' index
const S_OUT = 7; // ref $strData (output buffer)
const S_N = 8; // i32 output count
const S_C = 9; // i32
const S_HEX = 10; // i32 \uXXXX
const S_K = 11; // i32 hex loop counter
const S_SCAN = 12; // i32 first-pass scan cursor

function stringCursor(b: JsonParseBindings) {
  const { strDataTypeIdx, throwSyntaxError } = b;
  const sLoadC: NeutralInstr[] = [
    { op: "local.get", index: S_DATA },
    { op: "local.get", index: S_POS },
    { op: "sequence.get_unsigned", type: strDataTypeIdx },
    { op: "local.set", index: S_C },
  ];
  const sAdvance: NeutralInstr[] = [
    { op: "local.get", index: S_POS },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: S_POS },
  ];
  const sEmit = (valueInstrs: NeutralInstr[]): NeutralInstr[] => [
    { op: "local.get", index: S_OUT },
    { op: "local.get", index: S_N },
    ...valueInstrs,
    { op: "sequence.set", type: strDataTypeIdx },
    { op: "local.get", index: S_N },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: S_N },
  ];
  const sHexDigit: NeutralInstr[] = [
    { op: "local.get", index: S_POS },
    { op: "local.get", index: S_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError(JSON_PARSE_ERRORS.end) },
    ...sLoadC,
    // §25.5.1 HexDigit strictness: c must be 0-9 (48-57), A-F (65-70) or a-f
    // (97-102). A non-hex byte (e.g. the `"` in a short `\u005"` escape, or the
    // `X` in `\u0X50`) is a SyntaxError — the old code silently treated ANY
    // byte as a digit, accepting invalid escapes (15.12.1.1-g5-2 / g5-3).
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 48 },
    { op: "i32.ge_s" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 57 },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 65 },
    { op: "i32.ge_s" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 70 },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "i32.or" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 97 },
    { op: "i32.ge_s" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 102 },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "i32.or" },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError(JSON_PARSE_ERRORS.unicode) },
    { op: "local.get", index: S_HEX },
    { op: "i32.const", value: 4 },
    { op: "i32.shl" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 58 },
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [{ op: "local.get", index: S_C }, { op: "i32.const", value: 48 }, { op: "i32.sub" }],
      else: [
        { op: "local.get", index: S_C },
        { op: "i32.const", value: 97 },
        { op: "i32.ge_s" },
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [{ op: "local.get", index: S_C }, { op: "i32.const", value: 87 }, { op: "i32.sub" }],
          else: [{ op: "local.get", index: S_C }, { op: "i32.const", value: 55 }, { op: "i32.sub" }],
        },
      ],
    },
    { op: "i32.add" },
    { op: "local.set", index: S_HEX },
    ...sAdvance,
  ];

  return { sLoadC, sAdvance, sEmit, sHexDigit };
}

export function jsonStringBody(b: JsonParseBindings): NeutralInstr[] {
  const strings = stringCursor(b);
  const { jsonPTypeIdx, strDataTypeIdx, strTypeIdx, throwSyntaxError } = b;
  const { sLoadC, sAdvance, sEmit, sHexDigit } = strings;
  const strParseBody: NeutralInstr[] = [
    { op: "local.get", index: S_P },
    { op: "object.as", type: jsonPTypeIdx },
    { op: "local.set", index: S_PS },
    { op: "local.get", index: S_PS },
    { op: "record.get", type: jsonPTypeIdx, field: 0 },
    { op: "local.set", index: S_DATA },
    { op: "local.get", index: S_PS },
    { op: "record.get", type: jsonPTypeIdx, field: 1 },
    { op: "local.set", index: S_POS },
    { op: "local.get", index: S_PS },
    { op: "record.get", type: jsonPTypeIdx, field: 2 },
    { op: "local.set", index: S_END },
    // opening '"'
    { op: "local.get", index: S_POS },
    { op: "local.get", index: S_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError(JSON_PARSE_ERRORS.end) },
    ...sLoadC,
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 34 },
    { op: "i32.ne" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError(JSON_PARSE_ERRORS.token) },
    ...sAdvance,
    { op: "local.get", index: S_POS },
    { op: "local.set", index: S_START },
    // first pass: scan to closing quote
    { op: "local.get", index: S_POS },
    { op: "local.set", index: S_SCAN },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: S_SCAN },
            { op: "local.get", index: S_END },
            { op: "i32.ge_s" },
            { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError(JSON_PARSE_ERRORS.unterminated) },
            { op: "local.get", index: S_DATA },
            { op: "local.get", index: S_SCAN },
            { op: "sequence.get_unsigned", type: strDataTypeIdx },
            { op: "local.set", index: S_C },
            { op: "local.get", index: S_C },
            { op: "i32.const", value: 34 },
            { op: "i32.eq" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: S_C },
            { op: "i32.const", value: 92 },
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: S_SCAN },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "local.set", index: S_SCAN },
              ],
            },
            { op: "local.get", index: S_SCAN },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: S_SCAN },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "local.get", index: S_SCAN },
    { op: "local.set", index: S_RAWEND },
    // buffer capacity = rawEnd - start
    { op: "local.get", index: S_RAWEND },
    { op: "local.get", index: S_START },
    { op: "i32.sub" },
    { op: "sequence.new_default", type: strDataTypeIdx },
    { op: "local.set", index: S_OUT },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: S_N },
    // second pass: copy/unescape until rawEnd
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: S_POS },
            { op: "local.get", index: S_RAWEND },
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            ...sLoadC,
            { op: "local.get", index: S_C },
            { op: "i32.const", value: 92 }, // '\'
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...sAdvance,
                { op: "local.get", index: S_POS },
                { op: "local.get", index: S_RAWEND },
                { op: "i32.ge_s" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: throwSyntaxError(JSON_PARSE_ERRORS.unterminated),
                },
                ...sLoadC,
                { op: "local.get", index: S_C },
                { op: "i32.const", value: 117 }, // 'u'
                { op: "i32.eq" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    ...sAdvance,
                    { op: "i32.const", value: 0 },
                    { op: "local.set", index: S_HEX },
                    { op: "i32.const", value: 0 },
                    { op: "local.set", index: S_K },
                    {
                      op: "block",
                      blockType: { kind: "empty" },
                      body: [
                        {
                          op: "loop",
                          blockType: { kind: "empty" },
                          body: [
                            { op: "local.get", index: S_K },
                            { op: "i32.const", value: 4 },
                            { op: "i32.ge_s" },
                            { op: "br_if", depth: 1 },
                            ...sHexDigit,
                            { op: "local.get", index: S_K },
                            { op: "i32.const", value: 1 },
                            { op: "i32.add" },
                            { op: "local.set", index: S_K },
                            { op: "br", depth: 0 },
                          ],
                        },
                      ],
                    },
                    ...sEmit([{ op: "local.get", index: S_HEX }]),
                  ],
                  else: [
                    ...sEmit([
                      { op: "local.get", index: S_C },
                      { op: "i32.const", value: 98 }, // 'b'
                      { op: "i32.eq" },
                      {
                        op: "if",
                        blockType: { kind: "val", type: i32 },
                        then: [{ op: "i32.const", value: 8 }],
                        else: [
                          { op: "local.get", index: S_C },
                          { op: "i32.const", value: 102 }, // 'f'
                          { op: "i32.eq" },
                          {
                            op: "if",
                            blockType: { kind: "val", type: i32 },
                            then: [{ op: "i32.const", value: 12 }],
                            else: [
                              { op: "local.get", index: S_C },
                              { op: "i32.const", value: 110 }, // 'n'
                              { op: "i32.eq" },
                              {
                                op: "if",
                                blockType: { kind: "val", type: i32 },
                                then: [{ op: "i32.const", value: 10 }],
                                else: [
                                  { op: "local.get", index: S_C },
                                  { op: "i32.const", value: 114 }, // 'r'
                                  { op: "i32.eq" },
                                  {
                                    op: "if",
                                    blockType: { kind: "val", type: i32 },
                                    then: [{ op: "i32.const", value: 13 }],
                                    else: [
                                      { op: "local.get", index: S_C },
                                      { op: "i32.const", value: 116 }, // 't'
                                      { op: "i32.eq" },
                                      {
                                        op: "if",
                                        blockType: { kind: "val", type: i32 },
                                        then: [{ op: "i32.const", value: 9 }],
                                        else: b.checkSimpleEscapes
                                          ? literalEscape(b, S_C)
                                          : [{ op: "local.get", index: S_C }],
                                      },
                                    ],
                                  },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                    ]),
                    ...sAdvance,
                  ],
                },
              ],
              else: [
                // §25.5.1 JSONString grammar: unescaped code units U+0000..U+001F
                // are NOT permitted in a JSON string — they must be escaped. An
                // unescaped control byte is a SyntaxError (15.12.1.1-g4-*). The
                // old copy loop passed them through verbatim.
                { op: "local.get", index: S_C },
                { op: "i32.const", value: 0x20 },
                { op: "i32.lt_u" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: throwSyntaxError(JSON_PARSE_ERRORS.control),
                },
                ...sEmit([{ op: "local.get", index: S_C }]),
                ...sAdvance,
              ],
            },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // advance past closing quote, write cursor back into p.pos
    { op: "local.get", index: S_RAWEND },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: S_POS },
    { op: "local.get", index: S_PS },
    { op: "local.get", index: S_POS },
    { op: "record.set", type: jsonPTypeIdx, field: 1 },
    // struct.new $NativeString(len=S_N, off=0, data=S_OUT)
    { op: "local.get", index: S_N },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: S_OUT },
    { op: "record.new", type: strTypeIdx },
  ];
  return strParseBody;
}
