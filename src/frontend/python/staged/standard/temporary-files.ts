// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The guest has one private /tmp per evaluation. Directory entries and open
 * descriptions hold the same node so unlink and dup have POSIX lifetimes. */
export const TEMPORARY_FILES = `
_cwd = "/"
def getcwd(): return _cwd
def getcwdb(): return _cwd.encode("utf-8")

def chdir(path):
    global _cwd
    key=_path(path,None)
    info=stat("/"+key)
    if not info.st_mode & 0o40000: _failure(NotADirectoryError,54,path)
    if not _allowed(info.st_mode,X_OK): _failure(PermissionError,2,path)
    _cwd="/"+key

def _temporary(key):
    import _staged
    return key in _nodes or (key.startswith("tmp/") and _staged.source_info(key) is None)

def _allowed(bits,mode):
    return (bits >> 6) & mode == mode

def access(path,mode,*,dir_fd=None,effective_ids=False,follow_symlinks=True):
    try: info=stat(path,dir_fd=dir_fd,follow_symlinks=follow_symlinks)
    except OSError: return False
    return _allowed(info.st_mode,mode)

# Files in the staged filesystem have a deterministic modification clock.
# Advancing it on mutation lets caches distinguish equal-size rewrites.
_mtime = 0
class _Node:
    readonly=False
    def replace(self,data):
        global _mtime
        _mtime+=1
        self.mtime=_mtime/1000000
        self.data=data
    def __init__(self,mode,ino=None,data=None):
        self.mode=mode
        self.links=1
        self.ino=ino
        self.replace(data)
    def stat(self):
        result=stat_result(self.mode,len(self.data) if self.data is not None else 0,self.ino,1)
        result.st_nlink=self.links
        result.st_ctime=result.st_atime=result.st_mtime=self.mtime
        return result

_nodes={"tmp":_Node(0o40777,1)}
_next_ino=2

def _check_parent(key,path):
    parent=key.rpartition("/")[0]
    if parent not in _nodes: _failure(FileNotFoundError,44,path)
    if _nodes[parent].data is not None: _failure(NotADirectoryError,54,path)
    if not _allowed(_nodes[parent].mode,W_OK|X_OK): _failure(PermissionError,2,path)

def _create(key,path,mode,directory):
    global _next_ino
    _check_parent(key,path)
    bits=mode & 0o777 & ~_mask
    node=_Node(bits | (0o40000 if directory else 0o100000),_next_ino,None if directory else b"")
    _next_ino+=1
    _nodes[key]=node
    return node

def _open_node(key,path,flags,mode):
    if key in _nodes:
        node=_nodes[key]
        if flags & O_CREAT and flags & O_EXCL: _failure(FileExistsError,20,path)
        if node.data is None:
            if flags & (O_WRONLY|O_TRUNC): _failure(IsADirectoryError,31,path)
        elif flags & O_DIRECTORY: _failure(NotADirectoryError,54,path)
        required=(R_OK if flags & O_RDONLY else 0) | (W_OK if flags & O_WRONLY else 0)
        if not _allowed(node.mode,required): _failure(PermissionError,2,path)
        if flags & O_TRUNC and node.mode & 0o100000: node.replace(b"")
        return node
    if not flags & O_CREAT or flags & O_DIRECTORY:
        _failure(FileNotFoundError,44,path)
    return _create(key,path,mode,False)

class _Descriptor:
    def __init__(self,key,node,flags):
        self.path=key
        self.node=node
        self.position=0
        self.flags=flags
        self.blocking=not flags & O_NONBLOCK
    def stat(self): return self.node.stat()
    def close(self): pass
    def read(self,length):
        if self.node.data is None: _failure(IsADirectoryError,31)
        if not self.flags & O_RDONLY: _failure(OSError,8)
        chunk=self.node.data[self.position:self.position+length]
        self.position+=len(chunk)
        return chunk
    def _resize(self,size):
        if not self.flags & O_WRONLY: _failure(OSError,8)
        if size<0: _failure(OSError,28)
        data=self.node.data
        self.node.replace(data[:size]+b"\\0"*max(0,size-len(data)))
    def write(self,data):
        if not self.flags & O_WRONLY: _failure(OSError,8)
        if not data: return 0
        start=len(self.node.data) if self.flags & O_APPEND else self.position
        if start>len(self.node.data): self._resize(start)
        end=start+len(data)
        self.node.replace(self.node.data[:start]+data+self.node.data[end:])
        self.position=end
        return len(data)

def lseek(fd,pos,how,/):
    entry=_descriptor(fd)
    if entry.path is None: _failure(OSError,70)
    if how==SEEK_CUR: pos+=entry.position
    elif how==SEEK_END: pos+=entry.stat().st_size
    elif how!=SEEK_SET: _failure(OSError,28)
    if pos<0: _failure(OSError,28)
    entry.position=pos
    return pos

def ftruncate(fd,size,/):
    entry=_descriptor(fd)
    if entry.path is None: _failure(OSError,28)
    if entry.path is None: _failure(OSError,28)
    entry._resize(size)

def readinto(fd,buffer,/):
    view=memoryview(buffer).cast("B")
    if view.readonly: raise TypeError("readinto() argument must be read-write bytes-like object")
    data=read(fd,len(view))
    view[:len(data)]=data
    return len(data)

def mkdir(path,mode=0o777,*,dir_fd=None):
    key=_new_entry(path,dir_fd,True)
    _create(key,path,mode,True)

def _chmod(node,mode):
    node.mode=(node.mode & 0o170000) | (mode & 0o7777)

def fchmod(fd,mode):
    entry=_descriptor(fd)
    node=getattr(entry,"node",None)
    if node is None: _failure(OSError,8)
    if node.readonly: _failure(OSError,69)
    _chmod(node,mode)

def chmod(path,mode,*,dir_fd=None,follow_symlinks=True):
    if isinstance(path,int): return fchmod(path,mode)
    key=_path(path,dir_fd,follow_symlinks)
    if key not in _nodes:
        _stat_key(key,path)
        _failure(OSError,69,path)
    _chmod(_nodes[key],mode)

def _remove(path,dir_fd,directory):
    name=_filename(path)
    if directory and name.rstrip("/").rpartition("/")[2] in (".",".."): _failure(OSError,28,path)
    key=_path(name,dir_fd,False,True)
    info=_stat_key(key,path)
    if key not in _nodes or key=="tmp": _failure(OSError,69,path)
    _check_parent(key,path)
    if directory:
        if not info.st_mode & 0o40000: _failure(NotADirectoryError,54,path)
        if listdir("/"+key): _failure(OSError,55,path)
    elif info.st_mode & 0o40000: _failure(IsADirectoryError,31,path)
    _nodes[key].links-=1
    del _nodes[key]

def unlink(path, *, dir_fd=None): _remove(path,dir_fd,False)
def rmdir(path, *, dir_fd=None): _remove(path,dir_fd,True)
remove=unlink
`;
