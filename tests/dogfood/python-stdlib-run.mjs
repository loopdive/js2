// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The reference interpreter only sees fixed standard-library probes, never the supplied files. */
import { execFileSync } from "node:child_process";
import { CHARACTER_MAPS } from "../../packages/frontend-python/src/staged/standard/names.ts";
import { finderFor, nameOf, tryImport } from "./python-stdlib-imports.ts";

const probes = new Map([
  ["__future__", "print(m.annotations.getOptionalRelease(), m.annotations.compiler_flag)"],
  ["bisect", "print(m.bisect_left([2, 4, 4, 8], 4), m.bisect_right([2, 4, 4, 8], 4))"],
  ["codecs", "print(m.lookup('UTF-8').name, m.encode('A€','utf8'), m.decode(b'\\x80','windows-1252'))"],
  ["colorsys", "print(m.rgb_to_hsv(0, 1, 0), m.hsv_to_rgb(0.5, 1, 1))"],
  ["email._parseaddr", "print(m.parsedate_tz('Fri, 21 Nov 1997 09:55:06 -0600'))"],
  ["encodings", "print(m.normalize_encoding('---UTF///8..abc ! X#'))"],
  ["encodings.ascii", "print(m.Codec().encode('abcé', 'replace'), m.Codec().decode(b'a\\xff', 'ignore'))"],
  ["encodings.latin_1", "print(m.Codec().decode(b'\\xe9'), m.Codec().encode('é'))"],
  ["encodings.utf_8", "d=m.IncrementalDecoder()\nprint(d.decode(b'\\xe2'),d.getstate(),d.decode(b'\\x82\\xac',True))"],
  ["encodings.utf_8_sig", "print(m.decode(b'\\xef\\xbb\\xbfhey'), m.encode('é'))"],
  ["genericpath", "print(m.commonprefix(['abc', 'abd', 'ab']))"],
  ["heapq", "print(list(m.merge([1,4], [], [2,3])), m.nlargest(2, [1,9,3]))"],
  ["quopri", "print(m.quote(b'\\xff'), m.unhex(b'1a'), m.needsquoting(b' ', True, False))"],
  ["random", "print(m.Random(42).getrandbits(16))"],
  ["stat", "print(m.S_ISREG(33188), m.S_ISDIR(16877), m.S_IMODE(33188))"],
]);

// A fixed allowlist keeps names from the supplied directory out of the reference process.
for (const name of CHARACTER_MAPS)
  probes.set(
    `encodings.${name}`,
    `codec = m.Codec()
text, count = codec.decode(bytes(range(256)), 'replace')
encoded, used = codec.encode(text, 'ignore')
print(count, [ord(c) for c in text], used, encoded.hex())`,
  );

function reference(name) {
  const code = probes.get(name);
  if (!code) return undefined;
  const expected = execFileSync("python3", ["-I", "-"], {
    input: "import " + name + " as m\n" + code,
    encoding: "utf8",
  });
  return { code, expected };
}

export async function imports(files, accepted, backend) {
  if (backend !== "wasmgc" && backend !== "linear") throw new Error("Expected wasmgc or linear");
  const find = finderFor(files);
  const rows = [];
  for (const file of accepted)
    rows.push(await tryImport(file, files.get(file), find, backend, reference(nameOf(file))));
  const count = (status) => rows.filter((row) => row.status === status).length;
  const probed = rows.filter((row) => row.matched !== undefined);
  const refusals = new Map();
  for (const { status, reason } of rows)
    if (status === "refused") refusals.set(reason, (refusals.get(reason) ?? 0) + 1);
  const summary = {
    backend,
    reference: execFileSync("python3", ["-I", "--version"], { encoding: "utf8" }).trim(),
    parsed: rows.length,
    shadowed: count("shadowed"),
    refused: count("refused"),
    compiled: count("failed") + count("initialized"),
    failed: count("failed"),
    initialized: count("initialized"),
    withoutMissingLookups: rows.filter((r) => r.status === "initialized" && !r.missing.length).length,
    planned: probes.size,
    probed: probed.length,
    matched: probed.filter((r) => r.matched).length,
    firstRefusals: Object.fromEntries([...refusals].sort((a, b) => b[1] - a[1])),
  };
  return { summary, rows };
}
