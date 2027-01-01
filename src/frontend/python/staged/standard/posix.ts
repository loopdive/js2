// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { DIRECTORIES, ENVIRON, EXPORTS_LIST, FS_CODEC } from "../../../../stdlib/generated/python-platform.js";
import { STRERROR } from "./errno.js";
import { PIPES } from "./pipes.js";
import { PATH_LOOKUP } from "./path-lookup.js";
import { TEMPORARY_FILES } from "./temporary-files.js";
/** Compiler-supplied sources and a private writable wasm32-wasi /tmp. */
export const POSIX = `
# Values from the bundled wasm32-wasi build, independent of the host.
O_ACCMODE = 503316480
O_APPEND = 1
O_CLOEXEC = 0
O_CREAT = 4096
O_DIRECTORY = 8192
O_DSYNC = 2
O_EXCL = 16384
O_EXEC = 33554432
O_NOCTTY = 0
O_NOFOLLOW = 16777216
O_NONBLOCK = 4
O_RDONLY = 67108864
O_RDWR = 335544320
O_RSYNC = 8
O_SEARCH = 134217728
O_SYNC = 16
O_TRUNC = 32768
O_TTY_INIT = 0
O_WRONLY = 268435456
environ = {}
# wasi-libc's single process identifier. No host process IDs are exposed.
def getpid(): return 42
_mask = 0o022
def umask(mask, /):
    global _mask
    previous = _mask
    _mask = mask & 0o777
    return previous
class stat_result:
    st_ctime=st_atime=st_mtime=0.0
    st_blksize=0
    st_nlink=1
    def __init__(self, mode, size, ino=None, dev=None):
        if ino is not None:
            self.st_ino, self.st_dev = ino, dev
        self.st_mode = mode
        self.st_size = size

${TEMPORARY_FILES}
F_OK, X_OK, W_OK, R_OK = 0, 1, 2, 4
SEEK_SET, SEEK_CUR, SEEK_END = 0, 1, 2
_fds = {}

_messages=${JSON.stringify(STRERROR)}
def strerror(code,/):
    if not isinstance(code,int): raise TypeError("an integer is required")
    return _messages[code] if 0<=code<len(_messages) else _messages[0]

def _failure(kind, code, filename=None):
    message=strerror(code)
    if filename is not None: raise kind(code,message,filename)
    raise kind(code,message)

def _descriptor(fd):
    if not isinstance(fd,int): raise TypeError("an integer is required")
    if fd not in _fds: _failure(OSError,8)
    return _fds[fd]

${PATH_LOOKUP}

def open(path, flags, mode=0o777, *, dir_fd=None):
    import _staged
    exclusive=flags & O_CREAT and flags & O_EXCL
    key=_path(path,dir_fd,not (exclusive or flags & O_NOFOLLOW))
    if _is_link(key):
        if exclusive: _failure(FileExistsError,20,path)
        _failure(OSError,32,path)
    if len(_fds)>=_fd_limit-_first_fd: _failure(OSError,33)
    if _temporary(key):
        node=_open_node(key,path,flags,mode)
        if node.mode & 0o170000 == 0o10000: return _allocate(_fifo(node,flags,path))
    else:
        if flags & (O_CREAT|O_TRUNC|O_WRONLY): _failure(OSError,69,path)
        info=stat("/"+key)
        data=None
        if info.st_mode & 0o100000:
            if flags & O_DIRECTORY: _failure(NotADirectoryError,54,path)
            data=_staged.read_source(key,"rb").encode("utf-8")
        node=_Node(info.st_mode,info.st_ino,data)
        node.readonly=True
    return _allocate(_Descriptor(key,node,flags))

${PIPES}

# Descriptors 0-2 are streams and 3-4 are the guest's preopened directories.
_first_fd=5
_fd_limit=256
_next_pipe=1
_inheritable={}

def _allocate(entry):
    fd=_first_fd
    while fd in _fds: fd += 1
    if fd>=_fd_limit: _failure(OSError,33)
    _fds[fd]=entry
    _inheritable[fd]=False
    return fd

def dup(fd,/): return _allocate(_descriptor(fd))
def dup2(fd,fd2,inheritable=True):
    entry=_descriptor(fd)
    if fd2<0 or fd2>=_fd_limit: _failure(OSError,8)
    assert fd2>=_first_fd, "redirecting a preopened descriptor is not supported"
    if fd!=fd2:
        if fd2 in _fds: close(fd2)
        _fds[fd2]=entry
        _inheritable[fd2]=bool(inheritable)
    return fd2

def get_inheritable(fd,/):
    _descriptor(fd)
    return _inheritable[fd]
def set_inheritable(fd,inheritable,/):
    _descriptor(fd)
    _inheritable[fd]=bool(inheritable)
def get_blocking(fd,/): return _descriptor(fd).blocking
def set_blocking(fd,blocking,/): _descriptor(fd).blocking=bool(blocking)
def isatty(fd,/):
    if not isinstance(fd,int): raise TypeError("an integer is required")
    return False

def fstat(fd): return _descriptor(fd).stat()
def close(fd):
    entry=_descriptor(fd)
    del _fds[fd]
    del _inheritable[fd]
    if not any(other is entry for other in _fds.values()): entry.close()
def read(fd,length,/):
    if length<0: _failure(OSError,28)
    return _descriptor(fd).read(length)
def write(fd,data,/):
    if not isinstance(data,(bytes,bytearray,memoryview)): raise TypeError("a bytes-like object is required")
    return _descriptor(fd).write(bytes(data))

def listdir(path="."):
    import _staged
    if path is None: path="."
    if isinstance(path,int):
        if _descriptor(path).path is None: _failure(NotADirectoryError,54)
        path="/"+_descriptor(path).path
    if not stat(path).st_mode & 0o40000: _failure(NotADirectoryError,54,path)
    key=_path(path,None)
    entries = _staged.source_children(key)
    for name in _nodes:
        parent,_,child=name.rpartition("/")
        if parent==key and child not in entries: entries.append(child)
    return [s.encode("utf-8","surrogateescape") for s in entries] if isinstance(path,bytes) else entries

class DirEntry:
    def __init__(self,parent,name):
        import posixpath
        self.name=name
        self._fd=parent if isinstance(parent,int) else None
        self.path=name if self._fd is not None else posixpath.join(parent,name)
    def __fspath__(self): return self.path
    def stat(self, *, follow_symlinks=True): return stat(self.path,dir_fd=self._fd,follow_symlinks=follow_symlinks)
    def inode(self): return self.stat(follow_symlinks=False).st_ino
    def _is(self,mode,follow):
        try: return self.stat(follow_symlinks=follow).st_mode & 0o170000 == mode
        except FileNotFoundError: return False
    def is_dir(self, *, follow_symlinks=True): return self._is(0o40000,follow_symlinks)
    def is_file(self, *, follow_symlinks=True): return self._is(0o100000,follow_symlinks)
    def is_symlink(self): return self._is(0o120000,False)

class _Scan:
    def __init__(self,path):
        self._it=iter([DirEntry(path,n) for n in listdir(path)])
    def __iter__(self): return self
    def __next__(self):
        item = next(self._it,None)
        if item is None: raise StopIteration
        return item
    def __enter__(self): return self
    def close(self): self._it=iter([])
    def __exit__(self,*args): self.close()

def scandir(path=None):
    return _Scan("." if path is None else path)

def fspath(path):
    if isinstance(path, (str, bytes)):
        return path
    kind = type(path)
    convert = getattr(kind, "__fspath__", None)
    if convert is None:
        raise TypeError("expected str, bytes or os.PathLike object, not " + kind.__name__)
    value = convert(path)
    if not isinstance(value, (str, bytes)):
        raise TypeError("expected " + kind.__name__ + ".__fspath__() to return str or bytes, not " + type(value).__name__)
    return value

class uname_result(tuple):
    __slots__ = ()
    @property
    def sysname(self): return self[0]
    @property
    def nodename(self): return self[1]
    @property
    def release(self): return self[2]
    @property
    def version(self): return self[3]
    @property
    def machine(self): return self[4]

def uname():
    return uname_result(("wasi","(none)","0.0.0","0.0.0","wasm32"))

def __getattr__(name):
    assert name in ("_fcopyfile","_path_splitroot_ex","_path_normpath"), f"posix.{name} is not supported"
    raise AttributeError(f"module 'posix' has no attribute '{name}'")

def urandom(size):
    assert False, "os.urandom() is not supported"
`;

export const OS = `
from posix import *
import sys
${FS_CODEC}
${EXPORTS_LIST}
import posixpath as path
name = "posix"
supports_fd = {stat,chmod,scandir,listdir}
supports_dir_fd = {open,stat,lstat,mkdir,unlink,rmdir,readlink,symlink,chmod,access,mkfifo}
supports_follow_symlinks = {stat,access}
${DIRECTORIES}
sep = "/"
pathsep = ":"
curdir = "."
pardir = ".."
altsep = None
extsep = "."
devnull = "/dev/null"
linesep = "\\n"
# The virtual process has no access to the build host's environment.
from _collections_abc import Mapping, MutableMapping
_process_environment = {}
def putenv(key,value,/):
    key,value=fsencode(key),fsencode(value)
    if b"\\x00" in key or b"\\x00" in value: raise ValueError("embedded null byte")
    if b"=" in key: raise ValueError("illegal environment variable name")
    _process_environment[key]=value
def unsetenv(key,/):
    _process_environment.pop(fsencode(key),None)
def reload_environ():
    environ._data.clear()
    environ._data.update(_process_environment)
${ENVIRON}
def __getattr__(name):
    assert name in ("fork","register_at_fork","sendfile","O_BINARY","O_TMPFILE","pipe2","O_NOINHERIT","O_PATH","O_TEMPORARY","execve","execv","getuid","waitpid","posix_spawn","POSIX_SPAWN_CLOSEFROM","system",
                    "copy_file_range","splice","chown","lchown","fchown","chflags",
                    "getgid","listxattr","lchmod","getppid","geteuid","kill","chroot","statvfs","fchdir","mknod"), f"os.{name} is not supported"
    raise AttributeError(f"module 'os' has no attribute '{name}'")

`;
