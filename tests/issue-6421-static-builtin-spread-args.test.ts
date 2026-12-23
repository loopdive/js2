import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/**
 * Standalone lane: the same calls with no host imports at all. Native strings
 * are not readable across the boundary, so each probe answers a number.
 */
const STANDALONE_SOURCE = `
function fromLiteral() { return String.fromCharCode(...[65, 66, 67]); }
function fromLiteralWithFixed() { return String.fromCharCode(48, ...[65, 66, 67]); }
function fromCarrier() { return String.fromCharCode(...new Uint8Array([72, 73, 74])); }
function fromDynamicArray(csv) { return String.fromCharCode(...csv.split(",").map(Number)); }
function codePointsFromLiteral() { return String.fromCodePoint(...[0x1f600, 65]); }
function arrayOfSpread() { return Array.of(...[1, 2, 3]); }

export function literalLength() { return fromLiteral().length; }
export function literalFirstCode() { return fromLiteral().charCodeAt(0); }
export function literalLastCode() { return fromLiteral().charCodeAt(2); }
export function literalWithFixedLength() { return fromLiteralWithFixed().length; }
export function carrierLength() { return fromCarrier().length; }
export function dynamicArrayLength() { return fromDynamicArray("65,66,67").length; }
export function codePointsLength() { return codePointsFromLiteral().length; }
export function arrayOfLength() { return arrayOfSpread().length; }
export function arrayOfSecond() { return arrayOfSpread()[1]; }

`;

/**
 * The standalone controls live in their OWN module. On the parent commit
 * `Array.of(...xs)` leaked `__js_array_new` / `__array_of` into a standalone
 * build, so the module above cannot be instantiated there at all — a control
 * sharing it would fail for that reason and prove nothing.
 */
const STANDALONE_CONTROL_SOURCE = `
export function controlNoSpreadLength() { return String.fromCharCode(65, 66, 67).length; }
export function controlCodePointNoSpread() { return String.fromCodePoint(0x1f600, 65).length; }
export function controlMathMax() { return Math.max(...[1, 5, 3]); }
export function controlArrayOfLength() { return Array.of(1, 2, 3).length; }
`;

const standaloneModules = new Map<string, Promise<WebAssembly.Exports>>();
function standaloneLane(key: string, source: string): Promise<WebAssembly.Exports> {
  let cached = standaloneModules.get(key);
  if (cached === undefined) {
    cached = (async () => {
      const result = await compile(source, {
        fileName: `issue-6421-${key}.js`,
        allowJs: true,
        skipSemanticDiagnostics: true,
        target: "standalone",
        hostBridge: "always",
      });
      expect(result.success, result.errors.map((error) => `L${error.line}: ${error.message}`).join("\n")).toBe(true);
      const { instance } = await WebAssembly.instantiate(result.binary, result.importObject ?? {});
      return instance.exports;
    })();
    standaloneModules.set(key, cached);
  }
  return cached;
}

const STANDALONE_ROWS: readonly { name: string; expected: number }[] = [
  { name: "literalLength", expected: 3 },
  { name: "literalFirstCode", expected: 65 },
  { name: "literalLastCode", expected: 67 },
  { name: "literalWithFixedLength", expected: 4 },
  { name: "carrierLength", expected: 3 },
  { name: "dynamicArrayLength", expected: 3 },
  { name: "codePointsLength", expected: 3 },
  { name: "arrayOfLength", expected: 3 },
  { name: "arrayOfSecond", expected: 2 },
];

const STANDALONE_CONTROLS: readonly { name: string; expected: number }[] = [
  { name: "controlNoSpreadLength", expected: 3 },
  { name: "controlCodePointNoSpread", expected: 3 },
  { name: "controlMathMax", expected: 5 },
  { name: "controlArrayOfLength", expected: 3 },
];

describe("#6421 standalone lane — the same expansion with no host imports", () => {
  // Parent commit: all nine fail at INSTANTIATION, not on a value — a
  // standalone `Array.of(...xs)` fell through to the host path and imported
  // `__js_array_new` / `__array_of`, which the native-first adapter refuses to
  // bind ("legacy-semantic import owned by #4397"). That is a harder failure
  // than the length-0 vec the issue predicted.
  for (const row of STANDALONE_ROWS) {
    it(`${row.name} → ${row.expected} (parent: module would not instantiate)`, async () => {
      const exports = await standaloneLane("standalone", STANDALONE_SOURCE);
      expect((exports[row.name] as () => number)()).toBe(row.expected);
    });
  }
});

describe("#6421 standalone lane — the forms that already worked keep working", () => {
  for (const row of STANDALONE_CONTROLS) {
    it(`${row.name} → ${row.expected}`, async () => {
      const exports = await standaloneLane("standalone-control", STANDALONE_CONTROL_SOURCE);
      expect((exports[row.name] as () => number)()).toBe(row.expected);
    });
  }
});
