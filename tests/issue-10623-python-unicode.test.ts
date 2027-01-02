// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, describe } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import { characterByName, unicodeText } from "../packages/frontend-python/src/unicode.js";
import { UNICODE_DATA } from "../packages/frontend-python/src/generated/python-unicode.js";

it("keeps CPython's character database independent of the host", () => {
  const module = new WebAssembly.Module(Uint8Array.from(atob(UNICODE_DATA), (c) => c.charCodeAt(0)));
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const old of [false, true]) {
    for (const c of [0, 32, 65, 0xac00, 0xd7a3, 0x3400, 0x2a6d6, 0x1f9ea, 0x1b2fb, 0xf0000, 0xf0200, 0x10ffff]) {
      const name = unicodeText("name", c, old);
      if (name) expect(characterByName(name.toLowerCase(), old, true)).toBe(String.fromCodePoint(c));
    }
  }
  expect(characterByName("CJK UNIFIED IDEOGRAPH-03400")).toBeUndefined();
  expect(characterByName("TAMIL SYLLABLE SAI")).toBeUndefined();
  expect(characterByName("LATIN CAPITAL LETTER GHA", true, true)).toBeUndefined();
});

describe.each(["linear", "wasmgc"] as const)("CPython Unicode on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    const binary = compile(text);
    expect(binary.byteLength).toBeLessThan(50000);
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("decodes source, formatted text and the two escape codecs", async () => {
    await check(
      String.raw`import codecs
print(complex("\N{Em SPACE}(\N{EN SPACE}1+1j ) "))
print(f"\N{SNOWMAN}{1}\\N{2}", "\U0001f600",r"\N{LF}")
print(codecs.unicode_escape_decode(br"X\N{SPA", "strict", False))
print(codecs.unicode_escape_decode(br"X\N{SPACE}Y"))
print(br'\U00110000'.decode("unicode-escape","replace"))
print(br'\t\u00df'.decode("raw-unicode-escape"))
print("é😀".encode("unicode-escape"))
print("%02x" % 11,"%04X" % 12)`,
      "(1+1j)\n☃1\\N2 😀 \\N{LF}\n('X', 1)\n('X Y', 11)\n�\n\\tß\nb'\\\\xe9\\\\U0001f600'\n0b 000C\n",
    );
  });
  it("distinguishes names, named sequences, aliases, defaults and old properties", async () => {
    await check(
      String.raw`import unicodedata as u
print(u.unidata_version,u.ucd_3_2_0.unidata_version)
print(u.name("😀"),u.ucd_3_2_0.name("😀",None))
print(u.lookup("TAMIL SYLLABLE SAI"),ord(u.lookup("LF")),u.name(chr(0xf0200),17))
print(u.numeric("⅛"),u.digit("²"),u.decimal("٣"),u.combining("\u0327"),u.category("🍎"))
class Text(str): pass
s=Text("e\u0301")
print(type(u.normalize("NFC",s)) is str,u.normalize("NFC",s),u.is_normalized("NFD",s))
print(u.normalize("NFKC","ﬃ"),u.normalize("NFC","가"))
print(u.normalize("NFD","a"+"\u0300\u0327"*32) == "a"+"\u0327"*32+"\u0300"*32)`,
      "16.0.0 3.2.0\nGRINNING FACE None\nஸை 10 17\n0.125 2 3 202 So\nTrue é True\nffi 가\nTrue\n",
    );
  });
  it("uses the full casing tables and tests whole strings", async () => {
    await check(
      `print("Ǆ".title(),"straße".casefold(),"ΟΣ".lower(),"ß".upper(),"abc".capitalize())
print("a4".isalnum(),"٣".isdecimal(),"²".isdigit(),"⅛".isnumeric(),"ࠂ".isalpha())
print("".isprintable(),"".isupper(),"a_β".isidentifier(),"𐐀".istitle())`,
      "ǅ strasse ος SS Abc\nTrue True True True True\nTrue False True True\n",
    );
  });
  it("reads literal structures without calling code or resolving names", async () => {
    await check(
      String.raw`import ast
print(ast.literal_eval(r'["\N{SPACE}",(-1,2+3j),{"a":None}]'))
for expression in ["print('bad')","[str(9)]","1+1","f'{3}'","x","{**{}}"]:
    try:
        ast.literal_eval(expression)
    except ValueError:
        print("rejected")
try:
    ast.literal_eval(r'"\N{TAMIL SYLLABLE SAI}"')
except SyntaxError:
    print("sequence")`,
      "[' ', (-1, (2+3j)), {'a': None}]\n" + "rejected\n".repeat(6) + "sequence\n",
    );
  });
  it("refuses malformed named and numeric escapes", () => {
    for (const bad of [String.raw`\N{UNKNOWN}`, String.raw`\U00110000`, String.raw`\N{}`, String.raw`\u123`])
      expect(() => compile('print("' + bad + '")')).toThrow(/Unicode|escape/);
  });
});
