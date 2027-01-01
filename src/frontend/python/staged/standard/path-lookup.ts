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
    return _stat(info[0],info[1],_source_inodes[key],1,gid=0)

def _filename(value,operation):
    name=fspath(value)
    if isinstance(name,bytes):
        raw=name
        name=raw.decode("utf-8","surrogateescape")
    else:
        raw=name if name.isascii() else name.encode("utf-8","surrogateescape")
    if not name: _failure(FileNotFoundError,44,value)
    if "\\x00" in name:
        if operation: raise ValueError(operation+": embedded null character in path")
        raise ValueError("embedded null byte")
    if len(raw)>=4096: _failure(OSError,37,value)
    return name

def _is_link(key):
    return key in _nodes and _nodes[key].mode & 0o170000 == 0o120000

def _directory(key,filename):
    mode=_nodes[key].mode if key in _nodes else _stat_key(key,filename).st_mode
    if not mode & 0o40000: _failure(NotADirectoryError,54,filename)
    if not _allowed(mode,X_OK): _failure(PermissionError,2,filename)

def _path(filename,dir_fd,follow=True,entry=False,mkdir=False,operation=None):
    name=_filename(filename,operation)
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
    entering=True
    hops=0
    while pending:
        part=pending.pop()
        if part=="" or part==".": continue
        if part=="..":
            base=base.rpartition("/")[0]
            continue
        key=base+"/"+part if base else part
        # Like js2_resolve, validate the entire remaining path on entry
        # to a UTF-8 tree, including a return to the root through a link.
        if (entering or not base) and not name.isascii() and key!="tmp" and not key.startswith("tmp/"):
            try: (part+"/" + "/".join(pending[::-1])).encode("utf-8")
            except UnicodeEncodeError: _failure(OSError,25,filename)
        entering=False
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
    return _stat_key(_path(filename,dir_fd,follow_symlinks,operation='stat'),filename)

def lstat(filename, *, dir_fd=None):
    return _stat_key(_path(filename,dir_fd,False,operation='lstat'),filename)

def readlink(path, *, dir_fd=None):
    filename=fspath(path)
    key=_path(filename,dir_fd,False,operation="readlink")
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
    name=_filename(src,"symlink")
    try: target=name.encode("utf-8")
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
