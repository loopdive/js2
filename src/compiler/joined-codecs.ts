// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Node's original Brotli and Zstandard C libraries, only for programs that ask for them. */
import { type FinishedModule, unpackedWhenRead, unpacked } from "../emit/finished-module.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import { WasmEncoder } from "../emit/encoder.js";
import { OP } from "../emit/opcodes.js";
import type { WasmModule } from "../ir/types.js";
import { parseObject, type ParsedObject } from "../link/reader.js";
import { askedPosition, contractPosition, openModule } from "../runtime/platform/host-functions.js";
import { CODEC } from "../shared/contracts/engine-abi.js";
import { BitReader } from "../stdlib/compression/bit-reader.js";
import { Decompressor } from "../stdlib/compression/decompressor.js";
import { CODECS, CODEC_SIZE } from "../stdlib/generated/node-codecs.js";
import type { PhysicalModuleStorage } from "../wasm/physical/module-reservations.js";
import type { CompiledLibrary } from "./program-library.js";
import { joinNumericEngine } from "./joined-engine.js";

let library: ParsedObject | undefined;

function install<M extends PhysicalModuleStorage>(program: M, stub: number) {
  return joinNumericEngine(openModule(program), (library ??= unpack()), [], stub, "js2_codec", "codec:", true);
}

function unpack() {
  const reader = new BitReader();
  reader.open(Uint8Array.from(atob(CODECS), (byte) => byte.charCodeAt(0)));
  const unpacker = new Decompressor("gzip", 15, undefined);
  const bytes = new Uint8Array(CODEC_SIZE + 1);
  if (unpacker.read(reader, bytes) !== CODEC_SIZE || !unpacker.isFinished || reader.left)
    throw new Error("Incomplete compression engine");
  return parseObject("Node codecs", bytes.subarray(0, CODEC_SIZE));
}

export function withCodecs<M extends PhysicalModuleStorage>(program: M): M {
  const stub = askedPosition(program, CODEC);
  if (stub === undefined) return program;
  return install(program, stub).module;
}

/** A program on a stored library inherits the codec entry's index, but its
 * bytes live in the library. Patch just that body as the two binaries join. */
export function codecsBehindLibrary(
  program: WasmModule,
  compiled: CompiledLibrary,
  end: number,
  reached?: ReadonlySet<number>,
) {
  const functions = compiled.prefix.resources.filter((r) => r.kind === "function");
  const position = contractPosition({ functions }, CODEC);
  if (
    position === undefined ||
    (reached && !reached.has(position)) ||
    !compiled.links.functions.some((row) => row.includes(position))
  )
    return { module: program };
  if (compiled.part) throw new Error("The compression engine needs a single linked program");
  const index = end - functions.length + position;
  const stub = index - program.imports.length;
  const { module, entryIndex } = install(program, stub);
  const writer = new WasmEncoder();
  writer.bytes([0, OP.local_get, 0, OP.local_get, 1, OP.call]);
  writer.u32(entryIndex);
  writer.byte(OP.end);
  return { module, replacement: { index, body: writer.finish() } };
}

/** A finished program might still have packed bodies. Most need no unpacking. */
export function finishCodecs(program: FinishedModule): FinishedModule {
  if (contractPosition(program, CODEC) === undefined) return program;
  const stub = askedPosition(unpackedWhenRead(program), CODEC);
  return stub === undefined ? program : install(gcProgram(unpacked(program)), stub).module;
}
