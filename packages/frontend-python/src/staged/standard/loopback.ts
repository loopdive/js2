// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Descriptor state belongs to one evaluation. Mirror the guest's loopback.c and datagrams.c. */
export const LOOPBACK = `
_ANY="0.0.0.0"
_LOCAL="127.0.0.1"
_bound=[]
_next_port=49152
_next_inode=1

def _fail(code): _os._failure(OSError,code)

def _address(address,local=False):
    if not isinstance(address,tuple) or len(address)!=2: raise TypeError("AF_INET address must be a pair (host, port)")
    host,port=address
    if not isinstance(port,int): raise TypeError("port must be an integer")
    if port<0 or port>65535: raise OverflowError("port must be 0-65535.")
    host=gethostbyname(host)
    if host==_ANY:
        if not local: host=_LOCAL
    elif not host.startswith("127."):
        _fail(_errno.EADDRNOTAVAIL if local else _errno.ENETUNREACH)
    return host,port

def _matches(a,b):
    return a[1]==b[1] and (a[0]==_ANY or b[0]==_ANY or a[0]==b[0])

def _binding(address,kind,reuse=False):
    for entry in _bound:
        if entry.kind==kind and _matches(entry.local,address) and not (reuse and entry.reuse): return entry
    return None

def _receiver(dest,source):
    best=None
    rank=-1
    for entry in _bound:
        if entry.kind!=SOCK_DGRAM or not _matches(entry.local,dest): continue
        if entry.remote and not _matches(entry.remote,source): continue
        score=(2 if entry.remote else 0)+(entry.local[0]!=_ANY)
        if score>rank: best,rank=entry,score
    return best

class _Endpoint:
    path=None
    blocking=True
    remote=None
    local=(_ANY,0)
    backlog=queued=reuse=0
    incoming=outgoing=None
    linger=bytes(8)
    def __init__(self,kind):
        global _next_inode
        self.ino=_next_inode
        _next_inode+=1
        self.kind=kind
        self.pending=[]

    def stat(self): return _os.stat_result(0o140600,0,self.ino,4)

    def bind(self,address):
        global _next_port
        if self.local[1]: _fail(_errno.EINVAL)
        host,port=address
        if port:
            if _binding(address,self.kind,self.kind==SOCK_DGRAM and self.reuse): _fail(_errno.EADDRINUSE)
        else:
            while True:
                port=_next_port
                _next_port=49152 if port==65535 else port+1
                if not _binding((host,port),self.kind): break
        self.local=(host,port)
        _bound.insert(0,self)

    def sender(self):
        if not self.local[1]: self.bind(self.local)
        if self.local[0]==_ANY: self.local=(_LOCAL,self.local[1])

    def connect(self,remote):
        if self.kind==SOCK_DGRAM:
            if not remote[1]: _fail(_errno.EINVAL)
            self.sender()
            self.remote=remote
            return
        if self.remote or self.backlog: _fail(_errno.EISCONN)
        listener=_binding(remote,SOCK_STREAM)
        if not listener or len(listener.pending)>=listener.backlog:
            _fail(_errno.ECONNREFUSED)
        self.sender()
        self.remote=remote
        peer=_Endpoint(SOCK_STREAM)
        peer.linger=listener.linger
        peer.local,peer.remote=remote,self.local
        self.incoming=peer.outgoing=_os._Pipe()
        self.outgoing=peer.incoming=_os._Pipe()
        listener.pending.append(peer)

    def shutdown(self,how):
        if how & SHUT_RD and self.incoming:
            self.incoming.readable=False
            self.incoming=None
        if how & SHUT_WR and self.outgoing:
            self.outgoing.writable=False
            self.outgoing=None

    def close(self):
        if self in _bound: _bound.remove(self)
        if self.outgoing and any(self.linger[:4]) and not any(self.linger[4:]): self.outgoing.reset=True
        self.shutdown(SHUT_RDWR)
        if self.kind==SOCK_STREAM:
            for peer in self.pending: peer.close()
        self.pending.clear()

    def poll(self,mask):
        from select import POLLIN,POLLOUT,POLLHUP
        if self.kind==SOCK_DGRAM: return mask & (POLLOUT | (POLLIN if self.pending else 0))
        if self.backlog: return mask & POLLIN if self.pending else 0
        flags=0
        if mask & POLLIN:
            if not self.incoming or not self.incoming.writable: return POLLIN | POLLHUP
            elif self.incoming.buffer: flags|=POLLIN
        if mask & POLLOUT:
            if not self.outgoing or not self.outgoing.readable: flags|=POLLHUP
            elif len(self.outgoing.buffer)<self.outgoing.limit: flags|=POLLOUT
        return flags

    def write(self,data,dest=None):
        if self.kind==SOCK_DGRAM:
            if dest is None: dest=self.remote
            if not dest: _fail(_errno.ENOTCONN)
            if not dest[1]: _fail(_errno.EINVAL)
            if len(data)>65507: _fail(_errno.EMSGSIZE)
            if not self.local[1]: self.sender()
            source=(_LOCAL,self.local[1]) if self.local[0]==_ANY else self.local
            receiver=_receiver(dest,source)
            if receiver and receiver.queued+len(data)<=65536:
                receiver.pending.append((data,source))
                receiver.queued+=len(data)+24
            return len(data)
        if not self.remote: _fail(_errno.ENOTCONN)
        if not self.outgoing: _fail(_errno.EPIPE)
        return self.outgoing.write(data,self.blocking)

    def receive(self,length,flags):
        if flags & ~(MSG_PEEK|MSG_WAITALL): _fail(_errno.EINVAL)
        if self.kind==SOCK_DGRAM:
            if not self.pending: _os._would_block(self.blocking)
            data,source=self.pending[0]
            if not flags & MSG_PEEK:
                self.pending.pop(0)
                self.queued-=len(data)+24
            return data[:length],source
        if not self.remote: _fail(_errno.ENOTCONN)
        if not self.incoming: return b"",self.remote
        return self.incoming.read(length,self.blocking,flags & MSG_PEEK,flags & MSG_WAITALL),self.remote

    def read(self,length): return self.receive(length,0)[0]
`;
