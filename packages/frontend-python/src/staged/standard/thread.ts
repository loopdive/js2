// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The single-threaded WASI build has locks and a main thread but cannot spawn OS threads. */
export const THREAD = `
from _staged import get_ident, _wait_for_lock
_get_main_thread_ident = get_ident
TIMEOUT_MAX = 9223372036.0
error = RuntimeError
_stack = 0

def _is_main_interpreter(): return True
def daemon_threads_allowed(): return True
def _count(): return 0
def _shutdown(): return None

def stack_size(size=0, /):
    global _stack
    if not isinstance(size, int):
        raise TypeError("an integer is required")
    # The guest checks its 28 KiB stack guard before pthread's 32 KiB minimum.
    if size and size < 28672:
        raise ValueError("size must be at least 28672 bytes")
    if size and size < 32768:
        raise ValueError(f"size not valid: {size} bytes")
    old, _stack = _stack, size
    return old

def start_joinable_thread(function, /, handle=None, daemon=True):
    if not callable(function):
        raise TypeError("thread function must be callable")
    if handle is not None and not isinstance(handle, _ThreadHandle):
        raise TypeError("'handle' must be a _ThreadHandle")
    raise RuntimeError("can't start new thread")

def start_new_thread(function, args, /, *rest):
    if not callable(function):
        raise TypeError("first arg must be callable")
    if not isinstance(args, tuple):
        raise TypeError("2nd arg must be a tuple")
    if len(rest)>1 or (rest and not isinstance(rest[0], dict)):
        raise TypeError("optional 3rd arg must be a dictionary")
    return start_joinable_thread(function)

start_new = start_new_thread
def exit(): raise SystemExit
exit_thread = exit

class _local: pass
class _ThreadHandle:
    __slots__ = ("_ident","_done")
    def __init__(self):
        self._ident = 0
        self._done = False
    @property
    def ident(self): return self._ident
    def is_done(self): return self._done
    def _started(self):
        if not self._ident: raise RuntimeError("thread not started")
    def _set_done(self):
        self._started()
        self._done = True
    def join(self,timeout=None):
        self._started()
        if not self._done: raise RuntimeError("Cannot join current thread")

def _make_thread_handle(ident, /):
    handle = _ThreadHandle()
    handle._ident = ident
    return handle

def _check_timeout(blocking, timeout):
    if not isinstance(timeout,(int,float)):
        raise TypeError(f"'{type(timeout).__name__}' object cannot be interpreted as an integer or float")
    if timeout != timeout:
        raise ValueError("Invalid value NaN (not a number)")
    if timeout > TIMEOUT_MAX:
        raise OverflowError("timestamp out of range for platform time_t")
    if not blocking and timeout != -1:
        raise ValueError("can't specify a timeout for a non-blocking call")
    if timeout < 0 and timeout != -1:
        raise ValueError("timeout value must be a non-negative number")

class lock:
    __slots__ = ("_held","__weakref__")
    def __init__(self, *args):
        if args: raise TypeError(f"lock expected 0 arguments, got {len(args)}")
        self._held = False
    def locked(self, /): return self._held
    def acquire(self, blocking=True, timeout=-1):
        _check_timeout(blocking, timeout)
        if not self._held:
            self._held = True
            return True
        if not blocking or timeout == 0: return False
        return _wait_for_lock(timeout)
    def release(self, /):
        if not self._held: raise RuntimeError("release unlocked lock")
        self._held = False
    def __exit__(self, *exc): self.release()
    __enter__ = acquire
    acquire_lock = acquire
    release_lock = release
    locked_lock = locked

LockType = lock
def allocate_lock(*args):
    if args: raise TypeError(f"_thread.allocate_lock() takes no arguments ({len(args)} given)")
    return lock()
allocate = allocate_lock

class RLock:
    __slots__ = ("_depth","__weakref__")
    def __init__(self): self._depth = 0
    def locked(self, /): return self._depth != 0
    _is_owned = locked
    def _recursion_count(self): return self._depth
    def acquire(self, blocking=True, timeout=-1):
        _check_timeout(blocking,timeout)
        self._depth += 1
        return True
    __enter__ = acquire
    def _require_owner(self):
        if not self._depth: raise RuntimeError("cannot release un-acquired lock")
    def release(self, /):
        self._require_owner()
        self._depth -= 1
    def __exit__(self, *exc): self.release()
    def _release_save(self):
        self._require_owner()
        depth, self._depth = self._depth, 0
        return (depth, get_ident())
    def _acquire_restore(self, state, /):
        depth, owner = state
        if self._depth or owner != get_ident(): return _wait_for_lock(-1)
        self._depth = depth
`;
