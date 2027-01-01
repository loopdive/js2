// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Walk the staged namespace only. A link never names a file on the build host. */
export const PATH_LOOKUP = `
_source_inodes={}
def _stat_key(key,filename):
    global _next_ino
    import _staged
    if key in _nodes: return _nodes[key].stat()
    info=_staged.source_info(key or "/")
    if info is None: _failure(FileNotFoundError,44,filename)
    if key not in _source_inodes:
        _source_inodes[key]=_next_ino
        _next_ino+=1
    return stat_result(info[0],info[1],_source_inodes[key],1)

def _filename(value):
    name=fspath(value)
    if isinstance(name,bytes): name=name.decode("utf-8","surrogateescape")
    if not name: _failure(FileNotFoundError,44,value)
    if "\\x00" in name: raise ValueError("embedded null byte")
    if len(name)>=1024 and len(name.encode("utf-8","surrogateescape"))>=4096: _failure(OSError,37,value)
    return name

def _is_link(key):
    return key in _nodes and _nodes[key].mode & 0o170000 == 0o120000

def _directory(key,filename):
    mode=_nodes[key].mode if key in _nodes else _stat_key(key,filename).st_mode
    if not mode & 0o40000: _failure(NotADirectoryError,54,filename)
    if not _allowed(mode,X_OK): _failure(PermissionError,2,filename)

def _path(filename,dir_fd,follow=True,entry=False,mkdir=False):
    name=_filename(filename)
    if name.startswith("/"): base=""
    elif dir_fd is None: base=_cwd.lstrip("/")
    else:
        base=_descriptor(dir_fd).path
        if base is None: _failure(NotADirectoryError,54,filename)
        _directory(base,filename)
    # Resolve links before processing later '..' components. Relative
    # targets start in the link's parent, even for descriptor lookups.
    trailing=entry and name.endswith("/")
    if trailing: name=name.rstrip("/") or "/"
    pending=name.split("/")
    pending.reverse()
    hops=0
    while pending:
        part=pending.pop()
        if part=="" or part==".": continue
        if part=="..":
            base=base.rpartition("/")[0]
            continue
        key=base+"/"+part if base else part
        if _is_link(key) and (pending or follow):
            hops+=1
            if hops>40: _failure(OSError,32,filename)
            target=_nodes[key].data.decode("utf-8")
            if target.startswith("/"): base=""
            pending.extend(target.split("/")[::-1])
        else:
            if pending: _directory(key,filename)
            base=key
    if trailing:
        if _is_link(base): _failure(NotADirectoryError,54,filename)
        if not mkdir: _directory(base,filename)
    return base

def stat(filename, *, dir_fd=None, follow_symlinks=True):
    if isinstance(filename,int):
        if isinstance(filename,bool):
            import warnings
            warnings.warn("bool is used as a file descriptor",RuntimeWarning,stacklevel=2)
        return fstat(filename)
    return _stat_key(_path(filename,dir_fd,follow_symlinks),filename)

def lstat(filename, *, dir_fd=None): return stat(filename,dir_fd=dir_fd,follow_symlinks=False)

def readlink(path, *, dir_fd=None):
    filename=fspath(path)
    key=_path(filename,dir_fd,False)
    if not _is_link(key):
        _stat_key(key,path)
        _failure(OSError,28,path)
    target=_nodes[key].data
    return target if isinstance(filename,bytes) else target.decode("utf-8")

def _new_entry(path,dir_fd,directory=False):
    key=_path(path,dir_fd,False,True,directory)
    if key in _nodes: _failure(FileExistsError,20,path)
    if not _temporary(key): _failure(OSError,69,path)
    return key

def symlink(src,dst,target_is_directory=False,*,dir_fd=None):
    try: target=_filename(src).encode("utf-8")
    except UnicodeError: _failure(OSError,25,src)
    key=_new_entry(dst,dir_fd)
    node=_create(key,dst,0,False)
    node.mode=0o120777
    node.replace(target)

# The reference WASI link() exposes neither linkat flags nor dir_fd.
_default_follow=object()
def link(src,dst,*,src_dir_fd=None,dst_dir_fd=None,follow_symlinks=_default_follow):
    if src_dir_fd is not None or dst_dir_fd is not None:
        raise NotImplementedError("link: src_dir_fd and dst_dir_fd unavailable on this platform")
    if follow_symlinks is not _default_follow:
        raise NotImplementedError("link: follow_symlinks unavailable on this platform")
    old=_path(src,None,False)
    info=_stat_key(old,src)
    if info.st_mode & 0o40000: _failure(PermissionError,63,src)
    if old not in _nodes: _failure(OSError,69,src)
    key=_new_entry(dst,None)
    _check_parent(key,dst)
    node=_nodes[old]
    node.links+=1
    _nodes[key]=node
`;
