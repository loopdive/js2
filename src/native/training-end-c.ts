// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10733) A program that counts what runs writes its counters when it ends by itself. A server is ended by a signal, so
 * the instrumented one writes them then, too. The handler may do that only while the program waits: a signal in the middle
 * of an allocation could hang it. `JS2_COUNTS` is defined in no other program.
 */
export const TRAINING_END_C = `
#ifdef JS2_COUNTS
#include <signal.h>
#include <stdlib.h>
int __llvm_profile_write_file(void);
static void js2_end_training(int number) {
  (void)number;
  __llvm_profile_write_file();
  _Exit(0);
}
__attribute__((constructor)) static void js2_await_end(void) {
  signal(SIGTERM, js2_end_training);
  signal(SIGINT, js2_end_training);
}
#endif
`;
