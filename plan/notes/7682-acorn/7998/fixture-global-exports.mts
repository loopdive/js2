// #7998 polish: which proving-program rows export a global today (slice 2 turns program globals into read functions).
// Same compile as scripts/prepared-byte-identity.mts. Run from the tree root:
//   cd <tree> && npx tsx <this file> [--from N] [--to N] > fixture-global-exports.<commit>.out
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { provingOutcome, provingPrograms } = await import(
  pathToFileURL(resolve("tests/helpers/prepared-proving-programs.ts")).href
);

const argument = (name: string): number | undefined => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : Number(process.argv[index + 1]);
};
function exportsOf(bytes: Uint8Array): Array<[string, number]> {
  let p = 8;
  const u32 = () => {
    let result = 0,
      shift = 0,
      b;
    do {
      b = bytes[p++]!;
      result |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80);
    return result >>> 0;
  };
  while (p < bytes.length) {
    const id = bytes[p++]!;
    const size = u32();
    const end = p + size;
    if (id === 7) {
      const out: Array<[string, number]> = [];
      for (let n = u32(); n > 0; n--) {
        const len = u32();
        const name = new TextDecoder().decode(bytes.subarray(p, p + len));
        p += len;
        const kind = bytes[p++]!;
        u32();
        out.push([name, kind]);
      }
      return out;
    }
    p = end;
  }
  return [];
}
const to = Math.min(argument("--to") ?? provingPrograms.length, provingPrograms.length);
for (let row = argument("--from") ?? 0; row < to; row++) {
  const program = provingPrograms[row]!;
  const { outcome, binary } = await provingOutcome(program);
  if (!binary) continue;
  const globals = exportsOf(binary)
    .filter(([, kind]) => kind === 3)
    .map(([name]) => name);
  const target = (program.options as { target?: string }).target ?? "(default)";
  if (globals.length) console.log(`${row} ${target} ${globals.join(",")} ${outcome.slice(6, 18)}`);
}
console.log(`done ${to}`);
