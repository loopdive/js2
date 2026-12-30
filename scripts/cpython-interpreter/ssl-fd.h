// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <errno.h>
#include <fcntl.h>
#include <sys/socket.h>
#include <openssl/ssl.h>
#include <Python.h>

// OpenSSL's descriptor BIO treats ENOTCONN as temporary. The guest completes
// connect synchronously, so retrying after connect_ex failed can never succeed.
static long guest_bio_result(BIO *bio, int op, const char *data, size_t size, int arg, long value,
                             int result, size_t *processed) {
  if ((op == BIO_CB_return(BIO_CB_READ) || op == BIO_CB_return(BIO_CB_WRITE)) && result <= 0 && errno == ENOTCONN)
    BIO_clear_retry_flags(bio);
  return result;
}

static int js2_ssl_set_fd(SSL *ssl, int fd) {
  int type;
  socklen_t len = sizeof(type);
  if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &len) < 0) {
    PyErr_SetFromErrno(PyExc_OSError);
    return -1;
  }
  if (type != SOCK_STREAM) {
    PyErr_SetString(PyExc_NotImplementedError, "only stream sockets are supported");
    return -1;
  }
  BIO *bio = BIO_new_fd(fd, BIO_NOCLOSE); // The Python socket owns the descriptor.
  if (!bio) {
    PyErr_NoMemory();
    return -1;
  }
  BIO_set_callback_ex(bio, guest_bio_result);
  SSL_set_bio(ssl, bio, bio);
  return 0;
}
