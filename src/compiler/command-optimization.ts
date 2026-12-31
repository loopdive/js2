// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) A command exports its memory and does not run until the host calls it. At that point
// any bytes can be there. Optimize its code once for all initial contents of that memory.

import { BRANCH_HINT_SECTION } from "../emit/branch-hint-section.js";
import { WasmEncoder } from "../emit/encoder.js";
import { OP, SECTION } from "../emit/opcodes.js";
import { MODULE_HEADER, readSections, type WasmSection } from "../emit/wasm-sections.js";
import { keptOptimization } from "./optimization-store.js";
import { completedRetry } from "../shared/contracts/optimizer-warning.js";
import { ByteReader } from "../link/byte-reader.js";
import { optimizeBinaryAsync, validateEmittedBinary, type OptimizeOptions, type OptimizeResult } from "../optimize.js";
import { commandLiterals } from "./command-literals.js";

/** Only one defined, unshared 32-bit memory. No imported memory may precede it. */
function memoryOf(sections: WasmSection[]) {
  const memory = sections.find(({ id }) => id === SECTION.memory);
  if (!memory) return;
  const limits = new ByteReader(memory.content);
  if (limits.u32() !== 1 || !limits.remaining || limits.data[limits.pos]! > 1) return;
  const { min } = limits.limits();
  const imports = sections.find(({ id }) => id === SECTION.import);
  if (imports) {
    const reader = new ByteReader(imports.content);
    for (let n = reader.u32(); n; n--) {
      reader.name();
      reader.name();
      if (reader.byte() !== 0) return;
      reader.u32();
    }
  }
  const exports = sections.find(({ id }) => id === SECTION.export);
  if (!exports) return;
  const reader = new ByteReader(exports.content);
  for (let n = reader.u32(); n; n--) {
    const name = reader.name();
    const kind = reader.byte();
    const index = reader.u32();
    if (kind === 2 && index === 0 && name === "memory") return { memory, min };
  }
}

/** No passive segments, globals, or offsets that can trap. Their order, including overlaps, stays intact. */
function active(data: WasmSection, pages: number, visit?: (at: number, bytes: Uint8Array) => boolean): boolean {
  const reader = new ByteReader(data.content);
  for (let n = reader.u32(); n; n--) {
    if (reader.u32() !== 0 || reader.byte() !== OP.i32_const) return false;
    const at = reader.i32() >>> 0;
    if (reader.byte() !== OP.end) return false;
    const size = reader.u32();
    if (at + size > pages * 65536 || size > reader.remaining) return false;
    if (visit && !visit(at, reader.data.subarray(reader.pos, reader.pos + size))) return false;
    reader.pos += size;
  }
  return !reader.remaining;
}

// A memory-only module has no code that can observe the individual segments. Binaryen can split
// them around zeros or combine them across gaps. Optimize a mask of the nonzero bytes, then require
// exactly the same sequence of memory addresses before supplying the values from this invocation.
function imageLayout(image: Uint8Array, pages: number) {
  // Bound scratch space for the mask and address/value columns. Large images keep their original path.
  if (image.length > 1024 * 1024) return;
  const mask = Uint8Array.from(image);
  const addresses = new Uint32Array(image.length);
  const values = new Uint8Array(image.length);
  let length = 0;
  if (
    !visitImage(mask, pages, (at, value) => {
      addresses[length] = at;
      values[length++] = value;
      return 1;
    })
  )
    return;
  return {
    mask,
    bind(optimized: Uint8Array) {
      // The optimizer and its store can share this answer with concurrent or later builds.
      const result = Uint8Array.from(optimized);
      let index = 0;
      const matched = visitImage(result, pages, (at, value) =>
        value === 1 && index < length && addresses[index] === at ? values[index++] : undefined,
      );
      return matched && index === length ? result : undefined;
    },
  };
}

function visitImage(
  image: Uint8Array,
  pages: number,
  replace: (at: number, value: number) => number | undefined,
): boolean {
  const section = readSections(image, "command data").find(({ id }) => id === SECTION.data);
  if (!section) return true;
  let end = 0;
  return active(section, pages, (at, bytes) => {
    // Overlap is order-sensitive, including zero writes. Leave such inputs to the ordinary optimizer.
    if (at < end) return false;
    end = at + bytes.length;
    for (let i = 0; i < bytes.length; i++) {
      if (!bytes[i]) continue;
      const value = replace(at + i, bytes[i]!);
      if (value === undefined) return false;
      bytes[i] = value;
    }
    return true;
  });
}

/** Reuse the original section headers and copy each byte once, even for large initial memories. */
function encoded(binary: Uint8Array, { start, content }: WasmSection) {
  return binary.subarray(start, content.byteOffset - binary.byteOffset + content.length);
}

function moduleOf(sections: Uint8Array[]) {
  const result = new Uint8Array(sections.reduce((size, bytes) => size + bytes.length, MODULE_HEADER.length));
  result.set(MODULE_HEADER);
  let at = MODULE_HEADER.length;
  for (const section of sections) {
    result.set(section, at);
    at += section.length;
  }
  return result;
}

/** Absence of the data count in a valid module excludes memory.init and data.drop, even in nested code. */
function commandParts(binary: Uint8Array) {
  const sections = readSections(binary, "command");
  for (const { id, content } of sections) {
    if (id === SECTION.start || id === SECTION.dataCount) return;
    if (id === SECTION.custom) {
      const name = new ByteReader(content).name();
      if (name !== "name" && name !== BRANCH_HINT_SECTION) return;
    }
  }
  const data = sections.find(({ id }) => id === SECTION.data);
  const own = memoryOf(sections);
  if (!data || !own || !active(data, own.min)) return;
  const code = moduleOf(sections.filter((section) => section !== data).map((section) => encoded(binary, section)));
  const image = new WasmEncoder();
  image.section(SECTION.export, (out) => {
    out.u32(1);
    out.name("memory");
    out.byte(2);
    out.u32(0);
  });
  return {
    code,
    image: moduleOf([encoded(binary, own.memory), image.finish(), encoded(binary, data)]),
    pages: own.min,
  };
}

function join(code: Uint8Array, image: Uint8Array, pages: number) {
  const program = readSections(code, "command code");
  const contents = readSections(image, "command data");
  if (memoryOf(program)?.min !== pages || memoryOf(contents)?.min !== pages) return;
  if (program.some(({ id }) => id === SECTION.start || id === SECTION.dataCount || id === SECTION.data)) return;
  if (
    contents.some(
      ({ id }) =>
        id !== SECTION.memory &&
        id !== SECTION.export &&
        id !== SECTION.data &&
        id !== SECTION.dataCount &&
        id !== SECTION.custom,
    )
  )
    return;
  const data = contents.find(({ id }) => id === SECTION.data);
  const count = contents.find(({ id }) => id === SECTION.dataCount);
  if (!data) return code;
  if (!active(data, pages)) return;
  const out: Uint8Array[] = [];
  let needsCount = count;
  for (const section of program) {
    // The branch hint section immediately precedes the code. Its offsets are relative to each body.
    if (
      needsCount &&
      (section.id === SECTION.code ||
        (section.id === SECTION.custom && new ByteReader(section.content).name() === BRANCH_HINT_SECTION))
    ) {
      out.push(encoded(image, needsCount));
      needsCount = undefined;
    }
    out.push(encoded(code, section));
    if (section.id === SECTION.code) out.push(encoded(image, data));
  }
  if (!program.some(({ id }) => id === SECTION.code)) return;
  const result = moduleOf(out);
  return validateEmittedBinary(result).valid ? result : undefined;
}

/** Use the same optimizer on each input. A failed round must never expose an incomplete command. */
export async function optimizeCommand(binary: Uint8Array, options: OptimizeOptions): Promise<OptimizeResult> {
  const whole = () => optimizeBinaryAsync(binary, options);
  if (
    options.sourceMap ||
    options.preserveNames ||
    options.wasmBranchProfile ||
    options.train ||
    options.wasmBranchContexts ||
    options.isWholeProgram ||
    (options.passes ?? 1) !== 1 ||
    typeof globalThis.WebAssembly?.validate !== "function" ||
    options.timeoutMs !== undefined ||
    !validateEmittedBinary(binary).valid
  )
    return whole();
  let parts;
  try {
    parts = commandParts(binary);
  } catch {
    // The host may support encodings the section reader cannot decode.
    return whole();
  }
  if (!parts) return whole();
  const part = (input: Uint8Array) => keptOptimization(input, options, optimizeBinaryAsync);
  let literals;
  try {
    literals = commandLiterals(parts.code);
  } catch {
    // Unsupported instruction encoding. The ordinary code input remains usable.
  }
  const optimized = literals && validateEmittedBinary(literals.code).valid ? await part(literals.code) : undefined;
  let bound;
  // Binaryen can finish a validated retry without Flatten. Bind that program and keep
  // its diagnostic on both cache hits and misses, just like the store does.
  if (optimized?.optimized && (optimized.warning === undefined || completedRetry(optimized.warning))) {
    try {
      bound = literals?.bind(optimized.binary);
    } catch {
      // The optimizer changed a placeholder's representation.
    }
  }
  const program =
    optimized && bound && validateEmittedBinary(bound).valid ? { ...optimized, binary: bound } : await part(parts.code);
  if (!program.optimized) return { ...program, binary };
  const layout = imageLayout(parts.image, parts.pages);
  let contents = await part(layout?.mask ?? parts.image);
  if (layout && contents.optimized && !contents.warning) {
    let image;
    try {
      image = layout.bind(contents.binary);
    } catch {
      // An unfamiliar encoding need not prevent optimizing the original image.
    }
    contents = image ? { ...contents, binary: image } : await part(parts.image);
  }
  if (!contents.optimized) return { ...contents, binary };
  let joined;
  try {
    joined = join(program.binary, contents.binary, parts.pages);
  } catch {
    return whole();
  }
  if (!joined || contents.warning) return whole();
  return { ...program, binary: joined };
}
