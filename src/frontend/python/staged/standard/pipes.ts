// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A named FIFO holds its stream until the last open description closes.
 * dup() shares the same description, while another open counts as a new peer. */
export const PIPES = `
class _Pipe:
    # Capacity of the reference WASI runtime's in-memory pipe.
    limit=65536
    buffer=b""
    def __init__(self,connected=True):
        self.readable=self.writable=1 if connected else 0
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
    def __init__(self,pipe,reader,writer,blocking=True,node=None):
        self.pipe=pipe
        self.reader=reader
        self.writer=writer
        self.node=node
        self.blocking=blocking
        if reader: pipe.readable+=1
        if writer: pipe.writable+=1
    def stat(self):
        if self.node is not None: return self.node.stat()
        return stat_result(0o10600,0,self.pipe.ino,3)
    def close(self):
        if self.reader: self.pipe.readable-=1
        if self.writer: self.pipe.writable-=1
        if self.node is not None and not self.pipe.readable and not self.pipe.writable:
            self.node.pipe=None
    def read(self,length):
        if not self.reader: _failure(OSError,8)
        return self.pipe.read(length,self.blocking)
    def write(self,data):
        if not self.writer: _failure(OSError,8)
        return self.pipe.write(data,self.blocking,len(data)<=4096)

def pipe():
    global _next_pipe
    if len(_fds)>_fd_limit-_first_fd-2: _failure(OSError,33)
    data=_Pipe(False)
    data.ino=_next_pipe
    _next_pipe += 1
    return _allocate(_End(data,True,False)),_allocate(_End(data,False,True))

def mkfifo(path,mode=0o666,*,dir_fd=None):
    key=_new_entry(path,dir_fd)
    node=_create(key,path,mode,False)
    node.mode=(node.mode & 0o777) | 0o10000
    node.pipe=None

def _fifo(node,flags,path):
    if node.pipe is None: node.pipe=_Pipe(False)
    pipe=node.pipe
    reader=bool(flags & O_RDONLY)
    writer=bool(flags & O_WRONLY)
    blocking=not flags & O_NONBLOCK
    if writer and not reader and not pipe.readable:
        _failure(OSError,16 if blocking else 60,path)
    if reader and not writer and blocking and not pipe.writable: _would_block(True)
    return _End(pipe,reader,writer,blocking,node)
`;
