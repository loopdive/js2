// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Object pointers are opaque handles rooted by the caller until next returns.
#include <assert.h>
#include <stddef.h>

typedef void PyObject;
typedef struct {
    PyObject *tgtkey, *currkey, *currvalue;
    const void *currgrouper;
    PyObject *keyfunc;
} groupbyobject;
typedef struct {
    PyObject *parent, *tgtkey;
} _grouperobject;

static groupbyobject parent;
static _grouperobject child;
#define groupbyobject_CAST(op) ((groupbyobject *)(op))
#define _grouperobject_CAST(op) ((_grouperobject *)(op))
#define Py_LOCAL_INLINE(type) static inline type
#define Py_None NULL
#define Py_NewRef(obj) (obj)
#define Py_INCREF(obj) ((void)(obj))
#define Py_DECREF(obj) ((void)(obj))
#define Py_XDECREF Py_DECREF
#define Py_XSETREF(slot, obj) ((slot) = (obj))
#define Py_CLEAR(slot) ((slot) = NULL)

#define CALLBACK(name) __attribute__((import_module("python"), import_name(#name)))
CALLBACK(pull) PyObject *pull(void);
CALLBACK(apply) PyObject *apply(PyObject *);
CALLBACK(equal) int equal(PyObject *, PyObject *);
#define PyIter_Next(it) pull()
#define PyObject_CallOneArg(fn, obj) apply(obj)
#define PyObject_RichCompareBool(a, b, op) equal(a, b)
#define PyTuple_Pack(n, key, group) (key)

static PyObject *_grouper_create(groupbyobject *gbo, PyObject *key) {
    child.parent = gbo;
    child.tgtkey = key;
    gbo->currgrouper = &child;
    return &child;
}

#include "groupby-body.h"

// Only the active child can enter this frame. Keep the same C objects on
// callback re-entry, including when __eq__ consumes the buffered item.
__attribute__((export_name("load")))
void load(PyObject *target, PyObject *key, PyObject *item, int keyed) {
    parent.tgtkey = target;
    parent.currkey = key;
    parent.currvalue = item;
    parent.keyfunc = keyed ? &parent : Py_None;
    parent.currgrouper = NULL;
}

__attribute__((export_name("claim")))
void claim(PyObject *key) {
    _grouper_create(&parent, key);
}

__attribute__((export_name("advance")))
PyObject *advance(int inner) {
    return inner ? _grouper_next(&child) : groupby_next(&parent);
}

__attribute__((export_name("state")))
const groupbyobject *state(void) { return &parent; }
