// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { CLEANDOC, SUSPENSION_STATES } from "../../../../stdlib/generated/python-collections.js";
import { UNWRAP } from "../../../../stdlib/generated/python-dispatch.js";
import { INSPECTION } from "../../../../stdlib/generated/python-inspect-discovery.js";
import { SIGNATURES } from "../../../../stdlib/generated/python-introspection.js";
// ABCMeta assigns __abstractmethods__ after type.__new__ runs __init_subclass__.
// In that hook the namespace and bases already describe the eventual class.
export const INSPECT = `

import enum, types, re, itertools, sys
from annotationlib import Format,ForwardRef,get_annotations
from keyword import iskeyword
import functools
from collections import OrderedDict
CO_VARARGS=4
CO_VARKEYWORDS=8
_sentinel = object()

${INSPECTION}

def _signature_from_callable(obj, *, sigcls, follow_wrapper_chains, globals, locals, eval_str,annotation_format):
    bound = isinstance(obj, (type,types.MethodType))
    if isinstance(obj, type):
        new = obj.__new__
        if new is object.__new__ and obj.__init__ is object.__init__:
            return sigcls()
        obj = new if isfunction(new) and "__new__" in obj.__dict__ else obj.__init__
    elif bound:
        obj = obj.__func__
    if follow_wrapper_chains:
        obj = unwrap(obj)
    if obj is object.__init__:
        # Objects/typeobject.c, tp_init slot wrapper shared by types such as CodeType.
        return sigcls([Parameter('self', _POSITIONAL_ONLY),
                       Parameter('args', _VAR_POSITIONAL),
                       Parameter('kwargs', _VAR_KEYWORD)])
    if not isfunction(obj):
        def signature_of(target):
            return sigcls.from_callable(target, follow_wrapped=follow_wrapper_chains,
                globals=globals, locals=locals, eval_str=eval_str, annotation_format=annotation_format)
        if isinstance(obj, functools.partial):
            return _signature_get_partial(signature_of(obj.func),obj)
        call = _staged.instance_call(obj)
        if call is not None:
            return signature_of(call)
    sig = _signature_from_function(sigcls,obj,globals=globals,locals=locals,eval_str=eval_str,annotation_format=annotation_format)
    return _signature_bound_method(sig) if bound else sig


${UNWRAP}
${SIGNATURES}
${CLEANDOC}
${SUSPENSION_STATES}
import _staged
CO_GENERATOR = 32
CO_COROUTINE = 128
CO_ITERABLE_COROUTINE = 256
CO_ASYNC_GENERATOR = 512
_is_coroutine_mark = object()

def markcoroutinefunction(func):
    if hasattr(func, '__func__'):
        func = func.__func__
    func._is_coroutine_marker = _is_coroutine_mark
    return func

def iscoroutinefunction(obj):
    fn = getattr(obj, "__func__", obj)
    return _staged.is_async(fn) or getattr(fn, "_is_coroutine_marker", None) is _is_coroutine_mark

def isasyncgenfunction(obj):
    return _staged.is_async_gen(getattr(obj, "__func__", obj))

def iscoroutine(obj):
    return type(obj) is _staged.suspension_type("coroutine")

def isasyncgen(obj):
    return type(obj) is _staged.suspension_type("async_generator")

def isawaitable(obj):
    return iscoroutine(obj) or hasattr(type(obj), "__await__") or _staged.awaitable(obj)

def isgenerator(obj):
    return type(obj) is _staged.suspension_type("generator")

def isabstract(object):
    if not isinstance(object, type):
        return False
    if hasattr(object, "__abstractmethods__"):
        return bool(object.__abstractmethods__)
    from abc import ABCMeta
    if not isinstance(object, ABCMeta):
        return False
    for member in object.__dict__.values():
        if getattr(member, "__isabstractmethod__", False):
            return True
    for base in object.__bases__:
        for key in getattr(base, "__abstractmethods__", ()):
            if getattr(getattr(object, key, None), "__isabstractmethod__", False):
                return True
    return False
`;
