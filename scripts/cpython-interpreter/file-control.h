// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/file.h>
#include <sys/ioctl.h>

// WASI SDK 29 defines the first four descriptor/status operations and
// struct flock, but lacks these commands. Keep their guest ABI local.
#define F_DUPFD 0
#define F_GETLK 5
#define F_SETLK 6
#define F_SETLKW 7
#define F_DUPFD_CLOEXEC 1030
#define F_SETPIPE_SZ 1031
#define F_GETPIPE_SZ 1032
#define F_RDLCK 0
#define F_WRLCK 1
#define F_UNLCK 2

static inline int js2_control_error(int error) {
  errno = error;
  return -1;
}

struct inode;
int js2_change_lock(struct inode *inode, uint8_t *held, int operation);
int js2_control_int(int fd, int code, int value);
int js2_control_buffer(int fd, int code, void *data, size_t size);
int js2_record_lock(int fd, int code, struct flock *record);
int js2_ioctl(int fd, unsigned long code, void *data, size_t size);
