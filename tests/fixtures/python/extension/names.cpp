// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of tally.c that is in C++. */

/** Another library could replace it, so this one imports it, although it defines it. */
template <typename Value> __attribute__((noinline)) Value checked(Value value) {
  if (value < 0) throw value;
  return value;
}

/** Filled by a constructor, before Python knows the library. */
struct Limit {
  int value;
  Limit() : value(checked(1000)) {}
};
static Limit limit;

extern "C" {
const char *tally_names[] = {"none", "one", "many"};
int tally_checked(int value) { return checked(value) < limit.value ? value : limit.value; }
}
