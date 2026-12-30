// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// From this directory after building the interpreter in $work:
// bash ../../../../scripts/cpython-interpreter/compiler.sh "$work" clang -I/include/python3.14 -shared peers.c -o peers.abi3.so
#define Py_LIMITED_API 0x030b0000
#include <Python.h>
#include <netdb.h>
#include <sys/socket.h>

// The resolver's caller can free any sublist independently. Use the first
// answer after freeing the second, then send through a Python-owned socket.
static PyObject *send_message(PyObject *self, PyObject *args) {
  int fd;
  const char *service;
  if (!PyArg_ParseTuple(args, "is", &fd, &service)) return NULL;
  struct addrinfo *addresses;
  int error = getaddrinfo("localhost", service, NULL, &addresses);
  if (error) return PyErr_Format(PyExc_OSError, "%s", gai_strerror(error));
  struct addrinfo *rest = addresses->ai_next;
  if (!rest || addresses->ai_socktype != SOCK_STREAM || rest->ai_socktype != SOCK_DGRAM) {
    freeaddrinfo(addresses);
    return PyErr_Format(PyExc_RuntimeError, "missing address");
  }
  addresses->ai_next = NULL;
  freeaddrinfo(rest);
  int result = connect(fd, addresses->ai_addr, addresses->ai_addrlen);
  freeaddrinfo(addresses);
  if (result < 0 || send(fd, "hello", 5, 0) < 0) return PyErr_SetFromErrno(PyExc_OSError);
  Py_RETURN_NONE;
}

static PyMethodDef methods[] = {{"send_message", send_message, METH_VARARGS, NULL}, {NULL}};
static struct PyModuleDef module = {PyModuleDef_HEAD_INIT, "peers", NULL, 0, methods};
PyMODINIT_FUNC PyInit_peers(void) { return PyModule_Create(&module); }
