// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Nonblocking WASI descriptor queries, using only the evaluator's descriptor table. */
export const SELECT = `
import posix as _os
error=OSError
POLLIN=POLLRDNORM=1
POLLOUT=POLLWRNORM=2
POLLPRI=0
POLLERR=4096
POLLHUP=8192
POLLNVAL=16384

def __getattr__(name):
    assert name in ("PIPE_BUF","kqueue","epoll","devpoll","kevent"), f"select.{name} is not supported"
    raise AttributeError(f"module 'select' has no attribute '{name}'")

def _fd(item):
    fd=item
    if not isinstance(fd,int):
        if isinstance(item,(str,bytes,tuple,list,float,dict)) or not hasattr(item,"fileno"): raise TypeError("argument must be an int, or have a fileno() method.")
        fd=item.fileno()
        if not isinstance(fd,int): raise TypeError("fileno() returned a non-integer")
    if fd<0: raise ValueError(f"file descriptor cannot be a negative integer ({fd})")
    return fd

def _events(mask):
    if not isinstance(mask,int): raise TypeError("an integer is required")
    if mask<0: raise ValueError("Cannot convert negative int")
    if mask>65535: raise OverflowError("Python int too large for C unsigned short")
    return mask

def _ready(fd, mask):
    if mask==0: return 0
    if not mask & (POLLIN|POLLOUT): raise OSError(52,"Function not implemented")
    # Stdio streams and the two preopened directories do not support polling.
    if fd<_os._first_fd: return POLLERR
    if fd not in _os._fds: return POLLNVAL
    entry=_os._fds[fd]
    if entry.path is not None: return mask & POLLIN
    if not isinstance(entry,_os._End): return entry.poll(mask)
    pipe=entry.pipe
    if entry.reader:
        flags=POLLNVAL if mask & POLLOUT else 0
        if not mask & POLLIN: return flags
        if not pipe.writable: return flags | POLLHUP | POLLIN
        return flags | (POLLIN if pipe.buffer else 0)
    flags=POLLNVAL if mask & POLLIN else 0
    if not mask & POLLOUT: return flags
    if not pipe.readable: return flags | POLLHUP
    return flags | (POLLOUT if len(pipe.buffer)<pipe.limit else 0)

class poll:
    def __init__(self,key=None):
        if key is not _factory_key: raise TypeError("cannot create 'select.poll' instances")
        self._watched={}
    def register(self,fd,eventmask=POLLIN|POLLPRI|POLLOUT,/):
        self._watched[_fd(fd)]=_events(eventmask)
    def modify(self,fd,eventmask,/):
        fd=_fd(fd)
        eventmask=_events(eventmask)
        if fd not in self._watched: raise FileNotFoundError(44,"No such file or directory")
        self._watched[fd]=eventmask
    def unregister(self,fd,/):
        fd=_fd(fd)
        if fd not in self._watched: raise KeyError(fd)
        del self._watched[fd]
    def poll(self,timeout=None,/):
        result=[]
        for fd,mask in self._watched.items():
            ready=_ready(fd,mask)
            if ready: result.append((fd,ready))
        assert result or timeout==0, "blocking poll is not supported during staging"
        return result

# A callable object remains unbound when assigned to PollSelector._selector_cls.
_factory_key=object()
_Poll=poll
class _Factory:
    def __call__(self): return _Poll(_factory_key)
poll=_Factory()

def select(rlist,wlist,xlist,timeout=None,/):
    if timeout is not None and not isinstance(timeout,(int,float)): raise TypeError("timeout must be a float or None")
    if timeout is not None and timeout<0: raise ValueError("timeout must be non-negative")
    result=[]
    for group,mask in ((rlist,POLLIN),(wlist,POLLOUT),(xlist,POLLPRI)):
        try: iter(group)
        except TypeError:
            raise TypeError("arguments 1-3 must be sequences")
        ready=[]
        for item in group:
            fd=_fd(item)
            if fd>=1024: raise ValueError("filedescriptor out of range in select()")
            if _ready(fd,mask)&mask: ready.append(item)
        result.append(ready)
    assert timeout==0 or any(result), "blocking select is not supported during staging"
    return tuple(result)
`;
