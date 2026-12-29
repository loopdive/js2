// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10056) A benchmark as a native program: the module for linear memory, translated by `js2 --native`'s own steps, and a
// C `main` that times its export. The program measures itself, so starting the process is in no figure, as it is not for
// Node.js and Wasmtime.
import { spawnSync } from "node:child_process";
import { buildExecutable } from "../native/build-executable.js";
import type { PreparedBenchmarkOptions } from "./prepared-compile.js";

/** What `js2 --native` compiles for: linear memory, with vectors as wide as the processor has them. */
export const NATIVE_COMPILE = { target: "linear", laneWidth: "open" } as const satisfies PreparedBenchmarkOptions;

export interface NativeBenchmark {
  /** The export to time. It answers a number. */
  readonly entry: string;
  /** Whether `entry` takes a number. */
  readonly takesNumber?: boolean;
  /** A batch takes its iteration count followed by an input seed supplied at run time. */
  readonly takesSeed?: boolean;
  /** The program gets a text before every call, through the exports of `runtimeInputDriver`. */
  readonly takesText?: boolean;
  /** An export to call once after the last run, which may check the results. */
  readonly last?: string;
}

export interface NativeMeasurement {
  /** From the start of `main` to the first result. */
  readonly us: number;
  /** The first result, as a text. */
  readonly result: string;
  /** Result of the final timed call, when samples were requested. */
  readonly sampleResult?: string;
  /** Each a batch of calls, divided by their number. */
  readonly samplesUs: readonly number[];
  readonly batchSize: number;
}

export interface NativeRun {
  readonly argument?: number;
  /** Second numeric argument for a seeded batch, in place of text input. */
  readonly seed?: number;
  /** The text for `takesText`, in a file of UTF-16 code units. */
  readonly textFile?: string;
  readonly warmup?: number;
  readonly samples?: number;
  /** Calls are repeated until a sample takes this long; 0 times each call alone. */
  readonly sampleUs?: number;
}

const TIMEOUT_MS = 150_000;
const TEXT_BLOCK = 32;

const TEXT_C = String.raw`
double js2_resetSource(void), js2_appendSourceUnit(double), js2_finishSource(void);
double js2_appendSourceBlock(${Array.from({ length: TEXT_BLOCK }, () => "double").join(", ")});
static const u16 *text;
static size_t text_length;
static void read_text(const char *path) {
  struct stat found;
  int file = open(path, O_RDONLY);
  if (file < 0 || fstat(file, &found)) trap("the text of the benchmark cannot be read");
  text_length = (size_t)found.st_size / sizeof *text;
  text = mmap(0, (size_t)found.st_size, PROT_READ, MAP_PRIVATE | MAP_POPULATE, file, 0);
  if (text == MAP_FAILED) trap("the text of the benchmark cannot be read");
}
static void hand_over_text(void) {
  js2_resetSource();
  size_t i = 0;
  for (; i + ${TEXT_BLOCK} <= text_length; i += ${TEXT_BLOCK})
    js2_appendSourceBlock(${Array.from({ length: TEXT_BLOCK }, (_, i) => `text[i + ${i}]`).join(", ")});
  for (; i < text_length; i++) js2_appendSourceUnit(text[i]);
  js2_finishSource();
}
`;

const mainC = ({ entry, takesNumber, takesSeed, takesText, last }: NativeBenchmark): string => String.raw`
#include <stdio.h>
#ifndef MAP_POPULATE
#define MAP_POPULATE 0
#endif
double js2_${entry}(${takesSeed ? "double, double" : takesNumber ? "double" : "void"});
${last ? `double js2_${last}(void);` : ""}
${takesText ? TEXT_C : ""}
static double now_us(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (double)now.tv_sec * 1e6 + (double)now.tv_nsec / 1e3;
}
static double argument, seed, sample_result;
static double call(void) {
  ${takesText ? "hand_over_text();" : ""}
  return js2_${entry}(${takesSeed ? "argument, seed" : takesNumber ? "argument" : ""});
}
static double timed(u32 calls) {
  double result = 0, start = now_us();
  for (u32 i = 0; i < calls; i++) result = call();
  double elapsed = now_us() - start;
  sample_result = result;
  return elapsed;
}
/* The fields of NativeRun, in their order; without them the first call alone. */
int main(int argc, char **argv) {
  const char *given[] = {"0", "", "0", "0", "0"};
  for (int i = 0; i < 5 && i + 1 < argc; i++) given[i] = argv[i + 1];
  argument = atof(given[0]);
  ${takesSeed ? "seed = atof(given[1]);" : ""}
  ${takesText ? "read_text(given[1]);" : ""}
  u32 warmup = (u32)atoi(given[2]), samples = (u32)atoi(given[3]), batch = 1;
  double sample_us = atof(given[4]);
  double start = now_us();
  js2_prepare(argc, argv);
  double result = call();
  printf("{\"us\":%.3f,\"result\":\"%.17g\",\"samplesUs\":[", now_us() - start, result);
  timed(warmup);
  while (sample_us > 0 && batch < 1u << 20 && timed(batch) < sample_us) batch *= 2;
  for (u32 i = 0; i < samples; i++) printf("%s%.6f", i ? "," : "", timed(batch) / batch);
  ${last ? `js2_${last}();` : ""}
  printf("],\"batchSize\":%u", batch);
  if (samples) printf(",\"sampleResult\":\"%.17g\"", sample_result);
  puts("}");
  return 0;
}
`;

/** Writes `binary`, compiled with `NATIVE_COMPILE`, as a program that times itself. */
export function buildNativeBenchmark(binary: Uint8Array, output: string, benchmark: NativeBenchmark): void {
  const text = benchmark.takesText ? ["resetSource", "appendSourceBlock", "appendSourceUnit", "finishSource"] : [];
  const names = [benchmark.entry, ...text, ...(benchmark.last ? [benchmark.last] : [])];
  buildExecutable(binary, output, {}, { text: mainC(benchmark), entries: { names } });
}

/** Runs the program in a fresh process. Throws with the program's last words when it stops early. */
export function runNativeBenchmark(
  program: string,
  { argument = 0, seed, textFile = "", warmup = 0, samples = 0, sampleUs = 0 }: NativeRun,
): NativeMeasurement {
  const args = [argument, seed ?? textFile, warmup, samples, sampleUs].map(String);
  const { stdout, stderr, status, error } = spawnSync(program, args, { encoding: "utf8", timeout: TIMEOUT_MS });
  if (error) throw error;
  if (status !== 0) throw new Error(stderr.trim().split("\n").at(-1) || `the program ended with status ${status}`);
  return JSON.parse(stdout) as NativeMeasurement;
}
