// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** One callback stack per interpreter, including when atexit is reimported. */
export const AT_EXIT = `
import _staged
_callbacks = _staged.exit_callbacks

def register(func, /, *args, **kwargs):
    if not callable(func): raise TypeError("the first argument must be callable")
    _callbacks.append((func,args,kwargs))
    return func

def unregister(func, /):
    for i,entry in enumerate(_callbacks.copy()):
        if entry is not None and entry[0] == func and i < len(_callbacks) and _callbacks[i] is entry:
            _callbacks[i] = None

def _ncallbacks(): return len(_callbacks)
def _clear(): _callbacks.clear()

def _run_exitfuncs():
    pending = _callbacks.copy()
    _callbacks.clear()
    for entry in reversed(pending):
        if entry is None: continue
        func,args,kwargs = entry
        try: func(*args, **kwargs)
        except BaseException as error:
            import sys
            from types import SimpleNamespace
            sys.unraisablehook(SimpleNamespace(exc_type=type(error),exc_value=error,
                exc_traceback=error.__traceback__,err_msg="Exception ignored in atexit callback",object=func))

_staged.run_exitfuncs = _run_exitfuncs
`;
