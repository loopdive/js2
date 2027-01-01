// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// This guest has no host accounts, supplementary memberships or setgid.
#include "grp.h"
#include <stddef.h>
#include <string.h>

enum { GUEST_GID = 1000 };
static char *no_members[] = {NULL};
static struct group groups[] = {
    {"root", "*", 0, no_members},
    {"guest", "*", GUEST_GID, no_members},
};
static const size_t count = sizeof(groups) / sizeof(*groups);
static _Thread_local size_t next_group;

__attribute__((export_name("getgid"))) gid_t getgid(void) { return GUEST_GID; }
__attribute__((export_name("getegid"))) gid_t getegid(void) { return getgid(); }

__attribute__((export_name("getgrgid"))) struct group *getgrgid(gid_t id) {
  for (size_t i = 0; i < count; i++) if (groups[i].gr_gid == id) return &groups[i];
  return NULL;
}

__attribute__((export_name("getgrnam"))) struct group *getgrnam(const char *name) {
  for (size_t i = 0; i < count; i++) if (strcmp(name, groups[i].gr_name) == 0) return &groups[i];
  return NULL;
}

__attribute__((export_name("setgrent"))) void setgrent(void) { next_group = 0; }
__attribute__((export_name("getgrent"))) struct group *getgrent(void) {
  return next_group < count ? &groups[next_group++] : NULL;
}
__attribute__((export_name("endgrent"))) void endgrent(void) { next_group = 0; }
