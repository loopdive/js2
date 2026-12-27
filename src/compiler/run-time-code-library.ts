// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10218) The library that gives texts to QuickJS, and brings the engine into a program that has it. */
import { holdsTextRunner } from "../ir/eval/run-time-text.js";
import { RUN_IN_FUNCTION, RUN_TEXTS } from "../shared/contracts/engine-abi.js";
import { NATIVE_REALM_CATALOG } from "../runtime/contracts/native-realm-catalog.js";
import { GUEST, RUN_TIME_CODE, RUN_TIME_CODE_REFUSED } from "../stdlib/generated/run-time-code-library.js";
import { librarySupply, type SourceSupply } from "./realm-library-supply.js";

/** The engine calls it with what engine.c provides. */
const guest = `(function (engine) { ${GUEST} return guest(engine); })`;

/** Whether a program with this text could need it. */
const MAY_RUN_TEXTS = /\beval\b|\bFunction\b|\bconstructor\b/;

interface RunTimeCode {
  readonly library: SourceSupply;
  /** Undefined where the program may not run texts: then they throw. */
  readonly engine?: Uint8Array;
}

/** What the program of `texts` needs to run code that only run time knows, unless it certainly has none. */
export async function runTimeCode(texts: readonly string[], isAllowed: boolean): Promise<RunTimeCode | undefined> {
  if (!texts.some((text) => MAY_RUN_TEXTS.test(text))) return undefined;
  if (!isAllowed) return { library: supplyOf(RUN_TIME_CODE_REFUSED) };
  return { library: libraryFor(texts), engine: await loadEngine() };
}

let engine: Uint8Array | undefined;

const loadEngine = async (): Promise<Uint8Array> =>
  (engine ??= await unpacked((await import("../stdlib/generated/quickjs-engine.js")).QUICKJS));

const supplyOf = (text: string): SourceSupply =>
  librarySupply("run-time-code", text, [RUN_TEXTS, RUN_IN_FUNCTION], { isNeededBy: holdsTextRunner });

async function unpacked(base64: string): Promise<Uint8Array> {
  const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const ARRAYS =
  "Float32Array Float64Array Int8Array Int16Array Int32Array Uint8Array Uint8ClampedArray Uint16Array Uint32Array " +
  "BigInt64Array BigUint64Array";
/** The classes whose methods work on objects of their own only, so a text needs the program's for the program's. */
const CLASSES = `ArrayBuffer DataView Date Map Promise RegExp Set SharedArrayBuffer WeakMap WeakRef WeakSet ${ARRAYS}`;
/** Those whose values cross as they are. */
const PRIMITIVES = "AggregateError BigInt Boolean Number String Symbol";

/** The library for the program of `texts`: with the classes that those name and do not declare. */
function libraryFor(texts: readonly string[]): SourceSupply {
  const isShared = (name: string): boolean => {
    const use = new RegExp(name === "RegExp" ? "\\bRegExp\\b|[=(,:[!&|?;{}]\\s*/[^/*]" : `\\b${name}\\b`);
    const declaration = new RegExp(`\\b(?:class|function|var|let|const)\\s+${name}\\b`);
    return texts.some((text) => use.test(text)) && !texts.some((text) => declaration.test(text));
  };
  const classes = CLASSES.split(" ").filter(isShared);
  const shared = [...classes, ...PRIMITIVES.split(" ").filter(isShared)];
  const owners = ["%console%", ...classes.map((name) => `%${name}.prototype%`)];
  if (classes.some((name) => ARRAYS.includes(name))) owners.push("%TypedArray.prototype%");
  return supplyOf(`const GUEST = ${JSON.stringify(guest)};
const SHARED = [${shared.join(", ")}];
const SHARED_NAMES = ${JSON.stringify(shared)};
const METHODS = [typeof console.log, ...${JSON.stringify(owners.flatMap(namesOfMethods))}];
${RUN_TIME_CODE}`);
}

/** A program can call a built-in by a name that it computes only if it also spells that name somewhere. */
const namesOfMethods = (owner: string): readonly string[] =>
  NATIVE_REALM_CATALOG.intrinsics
    .find(({ id }) => id === owner)!
    .properties.flatMap(({ key }) => (key.kind === "string" && key.value !== "constructor" ? [key.value] : []));
