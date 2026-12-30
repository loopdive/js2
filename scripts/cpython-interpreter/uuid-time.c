// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// WASI has no persistent clock state or hardware node address. Use a
// random multicast node and a clock sequence local to this invocation.
#include "uuid.h"
#include "files.h"

#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static uint64_t last;
static uint8_t identity[8];

/** Discard any identity used while preparing an interpreter snapshot. */
void js2_uuid_reset(void) { last = 0; }

static int identify(void) {
  if (getentropy(identity, sizeof(identity)) < 0) return -1;
  identity[0] = (identity[0] & 0x3f) | 0x80;
  identity[2] |= 1; // multicast, never a hardware address
  return 0;
}

int js2_uuid_time(uuid_t out) {
  pthread_mutex_lock(&lock);
  if (!last && identify() < 0) {
    int error = errno;
    pthread_mutex_unlock(&lock);
    errno = error;
    return -1;
  }
  // 100 ns ticks since 1582-10-15, as in CPython's Lib/uuid.py.
  uint64_t now = js2_now() / 100 + UINT64_C(0x01b21dd213814000);
  if (now <= last) now = last + 1;
  last = now;
  memcpy(out + 8, identity, sizeof(identity));
  pthread_mutex_unlock(&lock);

  // The three timestamp fields have separate big-endian byte order.
  out[0] = now >> 24;
  out[1] = now >> 16;
  out[2] = now >> 8;
  out[3] = now;
  out[4] = now >> 40;
  out[5] = now >> 32;
  out[6] = 0x10 | ((now >> 56) & 0x0f);
  out[7] = now >> 48;
  return 0;
}
