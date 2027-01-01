// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { EXPORTS_LIST, FS_CODEC } from "../../../../stdlib/generated/python-platform.js";
import { STRERROR } from "./errno.js";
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
    st_mtime=0.0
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

def _path(filename, dir_fd):
    import posixpath as path
    filename=fspath(filename)
    if isinstance(filename,bytes): filename=filename.decode("utf-8")
    if not filename: _failure(FileNotFoundError,44,filename)
    if "\\x00" in filename: raise ValueError("embedded null byte")
    if filename.startswith("/"): return path.normpath(filename).lstrip("/")
    base=_cwd
    if dir_fd is not None:
        base=_descriptor(dir_fd).path
        if base is None or not stat("/"+base).st_mode & 0o40000: _failure(NotADirectoryError,54,filename)
    return path.normpath("/"+base+"/"+filename).lstrip("/")

def stat(filename, *, dir_fd=None, follow_symlinks=True):
    import _staged
    if isinstance(filename,int): return fstat(filename)
    key=_path(filename,dir_fd)
    if key in _nodes: return _nodes[key].stat()
    info=_staged.source_info(key or "/")
    if info is None: _failure(FileNotFoundError,44,filename)
    return stat_result(*info)

def lstat(filename, *, dir_fd=None): return stat(filename,dir_fd=dir_fd,follow_symlinks=False)

def readlink(filename, *, dir_fd=None):
    stat(filename,dir_fd=dir_fd)
    _failure(OSError,28,filename)

def open(path, flags, mode=0o777, *, dir_fd=None):
    import _staged
    key=_path(path,dir_fd)
    if len(_fds)>=_fd_limit-_first_fd: _failure(OSError,33)
    if _temporary(key):
        node=_open_node(key,path,flags,mode)
    else:
        if flags & (O_CREAT|O_TRUNC|O_WRONLY): _failure(OSError,69,path)
        info=stat("/"+key)
        data=None
        if info.st_mode & 0o100000:
            if flags & O_DIRECTORY: _failure(NotADirectoryError,54,path)
            data=_staged.read_source(key,"rb").encode("utf-8")
        node=_Node(info.st_mode,None,data)
    return _allocate(_Descriptor(key,node,flags))

class _Pipe:
    # Capacity of the reference WASI runtime's in-memory pipe.
    limit=65536
    buffer=b""
    readable=writable=True
    reset=False

    def read(self,length,blocking,peek=False,waitall=False):
        if self.reset and length and not self.buffer:
            self.reset=False
            _failure(ConnectionResetError,15)
        if length and self.writable and (not self.buffer or (waitall and blocking and len(self.buffer)<length)):
            _would_block(blocking)
        data=self.buffer[:length]
        if not peek: self.buffer=self.buffer[len(data):]
        return data

    def write(self,data,blocking,atomic=False):
        if not data: return 0
        if not self.readable: _failure(BrokenPipeError,64)
        room=self.limit-len(self.buffer)
        if not room or (atomic and len(data)>room): _would_block(blocking)
        chunk=data[:room]
        self.buffer+=chunk
        return len(chunk)

def _would_block(blocking):
    if blocking: _failure(OSError,16)
    _failure(BlockingIOError,6)

class _End:
    path=None
    blocking=True
    def __init__(self,pipe,reader):
        self.pipe=pipe
        self.reader=reader
    def stat(self): return stat_result(0o10600,0,self.pipe.ino,3)
    def close(self):
        if self.reader: self.pipe.readable=False
        else: self.pipe.writable=False
    def read(self,length):
        if not self.reader: _failure(OSError,8)
        return self.pipe.read(length,self.blocking)
    def write(self,data):
        if self.reader: _failure(OSError,8)
        return self.pipe.write(data,self.blocking,len(data)<=4096)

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

def pipe():
    global _next_pipe
    if len(_fds)>_fd_limit-_first_fd-2: _failure(OSError,33)
    data=_Pipe()
    data.ino=_next_pipe
    _next_pipe += 1
    return _allocate(_End(data,True)),_allocate(_End(data,False))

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
    return [s.encode("utf-8") for s in entries] if isinstance(path,bytes) else entries

class DirEntry:
    def __init__(self,parent,name):
        import posixpath
        self.name=name
        self.path=name if isinstance(parent,int) else posixpath.join(parent,name)
    def __fspath__(self): return self.path
    def stat(self, *, follow_symlinks=True): return stat(self.path)
    def is_dir(self, *, follow_symlinks=True): return bool(self.stat().st_mode & 0o40000)
    def is_file(self, *, follow_symlinks=True): return bool(self.stat().st_mode & 0o100000)
    def is_symlink(self): return False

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
    if isinstance(path,int): raise TypeError("scandir: path should be string, bytes, os.PathLike or None, not int")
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
supports_fd = {stat}
supports_dir_fd = {open,stat,lstat,mkdir,unlink,rmdir,readlink}
supports_follow_symlinks = {stat}
sep = "/"
pathsep = ":"
curdir = "."
pardir = ".."
altsep = None
extsep = "."
devnull = "/dev/null"
linesep = "\\n"
def getenv(key, default=None):
    return environ.get(key,default)
def __getattr__(name):
    assert name in ("fork","register_at_fork","sendfile","O_BINARY","O_TMPFILE","pipe2","O_NOINHERIT","O_PATH","O_TEMPORARY","execve","execv","getuid","waitpid","posix_spawn","POSIX_SPAWN_CLOSEFROM","system",
                    "copy_file_range","splice","chown","lchown","fchown","chflags",
                    "getgid","listxattr","lchmod","getppid","geteuid","kill","chroot","statvfs","fchdir","mkfifo","mknod"), f"os.{name} is not supported"
    raise AttributeError(f"module 'os' has no attribute '{name}'")

`;
