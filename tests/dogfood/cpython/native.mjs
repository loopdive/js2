// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { buildExecutable } from "../../../src/native/build-executable.ts";
import { PYTHON_MAIN, PYTHON_OUTPUT_C } from "../../../src/native/python-c.ts";
import { REQUEST_BYTES } from "./snapshot.mjs";

/** Each process starts from the same memory as the Wasm instance, including an empty request. */
export function buildNative({ binary, address }, file) {
  return buildExecutable(
    binary,
    file,
    {},
    {
      entries: PYTHON_MAIN.entries,
      text:
        PYTHON_OUTPUT_C +
        `
int main(int argc, char **argv) {
  if (argc != 2 || strlen(argv[1]) >= ${REQUEST_BYTES}) return 2;
#ifndef _WIN32
  /* Deep ASTs can exhaust the host stack before CPython reaches its own limit. */
  struct rlimit stack;
  const rlim_t wanted = 32 * 1024 * 1024;
  if (!getrlimit(RLIMIT_STACK, &stack) && stack.rlim_cur < wanted) {
    stack.rlim_cur = stack.rlim_max < wanted ? stack.rlim_max : wanted;
    if (setrlimit(RLIMIT_STACK, &stack)) perror("CPython test stack");
  }
#endif
  js2_prepare(argc, argv);
  memcpy(wasi_at(js2_memories[0], ${address}, ${REQUEST_BYTES}), argv[1], strlen(argv[1]));
  js2___module_init();
  write_units(stdout, 0, js2___stdout_prepare());
  return fflush(stdout) ? 1 : 0;
}`,
    },
  );
}
