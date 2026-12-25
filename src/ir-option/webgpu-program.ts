// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9380) Finds what a program uses of WebGPU, and joins the library of `src/stdlib/webgpu` to it. */
import type { MultiTypedAST } from "../checker/index.js";
import { HOST_AREA } from "../runtime/platform/wasi/host-area.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { WEBGPU_FEATURES, WEBGPU_LIMITS, WEBGPU_OPERATIONS } from "../shared/contracts/webgpu-abi.js";
import { MEMORY, TEXT } from "../stdlib/generated/system-library.js";
import { WEBGPU } from "../stdlib/generated/webgpu-library.js";
import { ts } from "../ts-api.js";
import type { JavaScriptProgram } from "./javascript-program.js";
import type { ProgramNeed } from "./program-needs.js";
import { isBareName, isGlobalName, membersRead } from "./system-program.js";

const LIBRARY = `${VALUE_BRIDGE_PREFIX}webgpu.js`;
const NAVIGATOR = "navigator";
/** The globals of WebGPU that a program names as values. */
const GLOBALS: ReadonlySet<string> = new Set([
  NAVIGATOR,
  "GPUBufferUsage",
  "GPUMapMode",
  "GPUShaderStage",
  "GPUBuffer",
  "GPUError",
  "GPUInternalError",
  "GPUOutOfMemoryError",
  "GPUValidationError",
]);

export interface WebgpuUse {
  /** The names that each file reads. */
  readonly readers: ReadonlyMap<string, ReadonlySet<string>>;
  /** The members of `navigator` that the program names and a native program does not have. */
  readonly missing: readonly ProgramNeed[];
}

/** Whether `name` reads one of the globals that the library has. */
export const isWebgpuName = (name: ts.Identifier): boolean => GLOBALS.has(name.text) && isBareName(name);

/** What the program uses of WebGPU, or nothing when it uses none. */
export function webgpuUse({ sourceFiles, checker }: MultiTypedAST): WebgpuUse | undefined {
  const readers = new Map<string, Set<string>>();
  const missing: ProgramNeed[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isWebgpuName(node) && isGlobalName(node, checker)) {
      const { fileName } = node.getSourceFile();
      readers.set(fileName, (readers.get(fileName) ?? new Set()).add(node.text));
      const others = node.text === NAVIGATOR ? (membersRead(node) ?? []).filter((name) => name !== "gpu") : [];
      missing.push(...others.map((name) => ({ what: `'${NAVIGATOR}.${name}'`, at: node })));
    }
    ts.forEachChild(node, visit);
  };
  for (const source of sourceFiles) if (!source.isDeclarationFile) visit(source);
  return readers.size > 0 ? { readers, missing } : undefined;
}

/** TypeScript's "Cannot find name", "Property does not exist on type" and its advice of a similar name. */
const MISSING: readonly number[] = [2304, 2339, 2551, 2552];

/** Whether `diagnostic` misses the types of WebGPU, which TypeScript's own library does not declare. */
export function missesWebgpu({ code, file, start = 0, length = 0 }: ts.Diagnostic): boolean {
  const name = file?.text.slice(start, start + length) ?? "";
  return MISSING.includes(code) && (name === "gpu" || /^GPU[A-Z]\w*$/.test(name));
}

/** The types that the checker would read out of the JavaScript are narrower than those of WebGPU, so it gets none: an element of `Array()` is of any type. */
const libraryText = (): string => `const [SHARED, SHARED_SIZE] = [${HOST_AREA.system.start}, ${HOST_AREA.system.size}];
const OPERATIONS = ${JSON.stringify(Object.fromEntries(WEBGPU_OPERATIONS.map((name, number) => [name, number])))};
const LIMITS = ${JSON.stringify(WEBGPU_LIMITS)};
const FEATURES = ${JSON.stringify(Object.keys(WEBGPU_FEATURES))};
${MEMORY}${TEXT}${WEBGPU}
const ${NAVIGATOR} = Array()[0] ?? { gpu };
export { ${[...GLOBALS].join(", ")} };
`;

/** Joins the library to the program. */
export function joinWebgpu({ files, nameOf }: JavaScriptProgram, { readers }: WebgpuUse): void {
  for (const [file, names] of readers) {
    // Behind the program's own text, whose lines stay where they are.
    files[nameOf(file)] += `\nimport { ${[...names].join(", ")} } from "${LIBRARY}";\n`;
  }
  files[LIBRARY] = libraryText();
}
