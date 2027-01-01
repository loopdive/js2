// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const start = `import os, errno
def rejects(code, call, *args, **kwargs):
    try:
        call(*args, **kwargs)
    except OSError as exc:
        assert exc.errno == code, (call.__name__, exc)
    else:
        raise AssertionError(call.__name__)
os.chdir('/tmp')
f = open('file', 'wb')
fd = f.fileno()
key = 'user.info'
`;

describe("#10553 guest extended attributes", { timeout: 60000 }, () => {
  it("keeps attributes on the inode until the last open description closes", async () => {
    const program =
      start +
      `
os.setxattr(fd, key, b'shared')
os.link('file', 'link')
os.rename('file', 'moved')
print(os.getxattr('link', key), os.listxattr('moved'))
os.unlink('link')
os.unlink('moved')
with open('moved', 'wb') as new:
    print(os.listxattr(new.fileno()))
dup = os.dup(fd)
f.close()
os.setxattr(dup, key, b'after unlink', os.XATTR_REPLACE)
print(os.getxattr(dup, key))
os.close(dup)
rejects(errno.EBADF, os.getxattr, dup, key)
`;
    expect(await linesOf(program)).toEqual(["b'shared' ['user.info']", "[]", "b'after unlink'"]);
  });

  it("shares directory metadata across relative paths, symlinks and descriptors", async () => {
    const program =
      start +
      `
os.mkdir('target')
os.symlink('target', 'alias')
os.setxattr('alias', key, b'directory')
os.setxattr('alias', 'trusted.link', b'link', follow_symlinks=False)
d = os.open('target', os.O_RDONLY)
print(os.getxattr(d, key), os.listxattr('alias', follow_symlinks=False))
os.chdir('target')
print(os.listxattr(), os.getxattr('../alias', 'trusted.link', follow_symlinks=False))
os.removexattr(d, key)
print(os.listxattr('../alias'))
import shutil
os.symlink('target', '../second')
shutil.copystat('../alias', '../second', follow_symlinks=False)
print(os.getxattr('../second', 'trusted.link', follow_symlinks=False), os.listxattr(d))
os.close(d)
`;
    expect(await linesOf(program)).toEqual([
      "b'directory' ['trusted.link']",
      "['user.info'] b'link'",
      "[]",
      "b'link' []",
    ]);
  });

  it("preserves binary values and existing data on failed updates", async () => {
    const program =
      start +
      `
rejects(errno.ENODATA, os.setxattr, fd, key, b'', os.XATTR_REPLACE)
os.setxattr('file', key, b'', os.XATTR_CREATE)
print(os.getxattr(fd, key))
large = bytes(range(256)) * 256
os.setxattr(fd, key, large, os.XATTR_REPLACE)
rejects(errno.EEXIST, os.setxattr, fd, key, b'', os.XATTR_CREATE)
rejects(errno.EINVAL, os.setxattr, fd, key, b'', 3)
rejects(errno.E2BIG, os.setxattr, fd, key, large + b'x')
rejects(errno.ERANGE, os.setxattr, fd, 'user.' + 'x'*251, b'')
rejects(errno.ENOTSUP, os.setxattr, fd, 'unknown.key', b'')
print(os.getxattr('file', key) == large)
os.removexattr(fd, key)
rejects(errno.ENODATA, os.getxattr, 'file', key)
rejects(errno.ENODATA, os.removexattr, fd, key)
`;
    expect(await linesOf(program)).toEqual(["b''", "True"]);
  });

  it("rechecks the inode permissions even for a descriptor opened before chmod", async () => {
    const program =
      start +
      `
os.setxattr(fd, key, b'original')
os.chmod('file', 0o400)
rejects(errno.EACCES, os.setxattr, fd, key, b'denied')
rejects(errno.EACCES, os.removexattr, 'file', key)
print(os.getxattr('file', key))
os.fchmod(fd, 0o200)
rejects(errno.EACCES, os.getxattr, fd, key)
os.setxattr('file', key, b'updated')
os.fchmod(fd, 0o600)
print(os.getxattr(fd, key))
`;
    expect(await linesOf(program)).toEqual(["b'original'", "b'updated'"]);
  });

  it("does not mutate the bundled library or attach storage to anonymous streams", async () => {
    const program =
      start +
      `
import shutil
print(os.listxattr(shutil.__file__))
rejects(errno.EROFS, os.setxattr, shutil.__file__, key, b'local')
rejects(errno.ENOENT, os.listxattr, 'no-such-file')
r, w = os.pipe()
rejects(errno.ENOTSUP, os.setxattr, r, key, b'')
os.close(r)
os.close(w)
os.setxattr(fd, key, bytes([0, 255]))
shutil.copy2('file', 'copy')
print(tuple(os.getxattr('copy', key)))
`;
    expect(await linesOf(program)).toEqual(["[]", "(0, 255)"]);
  });
});
