// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The SDK's inet_ntop and snprintf pull in fd_write via stdio. The resolver
// only formats IPv4 addresses, named services and unsigned 16-bit ports.
#include <arpa/inet.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

static int format_name(char *out, size_t size, const char *name) {
  size_t n = strlen(name);
  if (n < size) memcpy(out, name, n + 1);
  return n;
}
static int format_port(char *out, size_t size, unsigned port) {
  char digits[11] = {0}, *p = digits + 10;
  do {
    *--p = '0' + port % 10;
    port /= 10;
  } while (port);
  return format_name(out, size, p);
}
static const char *format_address(int family, const void *address, char *out, socklen_t size) {
  if (family != AF_INET || size < INET_ADDRSTRLEN) return NULL;
  const unsigned char *bytes = address;
  char *p = out;
  for (int i = 0; i < 4; ++i) {
    if (i) *p++ = '.';
    p += format_port(p, 4, bytes[i]);
  }
  return out;
}
#define inet_ntop format_address
#define snprintf(out, size, fmt, arg) _Generic((arg), const char *: format_name, unsigned: format_port)(out, size, arg)

#include "guest-resolver.h"

// Adapter for the guest's resolver.c. No guest pointers leave this module.
static struct transfer {
  char node[1024], service[256];
  char name[256], port[32], ip[INET_ADDRSTRLEN];
  int kind, protocol, number, both;
} io;

// Keep the memory view in resolver.ts and the C layout in lockstep.
_Static_assert(offsetof(struct transfer, service) == 1024 && offsetof(struct transfer, name) == 1280 &&
               offsetof(struct transfer, port) == 1536 && offsetof(struct transfer, ip) == 1568 &&
               offsetof(struct transfer, kind) == 1584 && sizeof(io) == 1600, "resolver ABI");

__attribute__((export_name("storage"))) void *storage(void) { return &io; }

__attribute__((export_name("resolve_address")))
int resolve_address(int operation, int family, int kind, int protocol, int flags, int present) {
  memset((char *)&io + offsetof(struct transfer, name), 0, sizeof(io) - offsetof(struct transfer, name));
  const char *node = (present & 1) ? io.node : NULL;
  const char *service = (present & 2) ? io.service : NULL;
  if (operation == 2) {
    struct in_addr address;
    if (!node || !inet_aton(node, &address)) return EAI_NONAME;
    inet_ntop(AF_INET, &address, io.ip, sizeof(io.ip));
    return 0;
  }
  struct addrinfo hints = {.ai_family = family, .ai_socktype = kind, .ai_protocol = protocol,
                           .ai_flags = operation ? AI_NUMERICHOST | AI_NUMERICSERV : flags};
  struct addrinfo *answer;
  int error = getaddrinfo(node, service, &hints, &answer);
  if (!error) {
    const struct sockaddr_in *address = (const struct sockaddr_in *)answer->ai_addr;
    if (operation) {
      error = getnameinfo(answer->ai_addr, answer->ai_addrlen, io.name, sizeof(io.name), io.port, sizeof(io.port), flags);
    } else {
      if (answer->ai_canonname) strcpy(io.name, answer->ai_canonname);
      inet_ntop(AF_INET, &address->sin_addr, io.ip, sizeof(io.ip));
      io.kind = answer->ai_socktype;
      io.protocol = answer->ai_protocol;
      io.number = ntohs(address->sin_port);
      io.both = answer->ai_next != NULL;
    }
    freeaddrinfo(answer);
  }
  if (error) strcpy(io.name, gai_strerror(error));
  return error;
}
