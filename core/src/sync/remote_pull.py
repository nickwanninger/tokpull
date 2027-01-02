import fnmatch
import hashlib
import json
import os
import struct
import sys
import zlib


def matches_pattern(relpath, basename, pattern):
    if "/" not in pattern:
        return fnmatch.fnmatchcase(basename, pattern)
    if pattern.startswith("/"):
        return fnmatch.fnmatchcase(relpath, pattern.lstrip("/"))
    if fnmatch.fnmatchcase(relpath, pattern):
        return True
    return fnmatch.fnmatchcase(relpath, "*/" + pattern)


def matches_any(relpath, patterns):
    basename = relpath.rsplit("/", 1)[-1]
    return any(matches_pattern(relpath, basename, p) for p in patterns)


def main():
    req = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    raw_roots = req.get("roots")
    if not raw_roots:
        raw_roots = [["", req["path"]]]
    patterns = req.get("include") or []
    known = req.get("known") or {}
    recent_cutoff = int(req.get("recent_cutoff_ns") or 0)

    existing_roots = []
    for prefix, raw_path in raw_roots:
        root = os.path.expanduser(raw_path)
        if os.path.isdir(root):
            existing_roots.append((prefix, root))

    if not existing_roots:
        sys.stderr.write(f"source path does not exist: {os.path.expanduser(raw_roots[0][1])}\n")
        return 2

    found = []
    for prefix, root in existing_roots:
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = sorted(
                d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))
            )
            for name in sorted(filenames):
                full = os.path.join(dirpath, name)
                if os.path.islink(full):
                    continue
                rel = os.path.relpath(full, root).replace(os.sep, "/")
                if matches_any(rel, patterns):
                    stored_rel = f"{prefix}/{rel}" if prefix else rel
                    found.append((stored_rel, full))

    found.sort(key=lambda item: item[0])

    out = sys.stdout.buffer
    out.write(b"TOKPULL1\n")
    out.flush()
    comp = zlib.compressobj(level=3)

    def send(chunk):
        if chunk:
            packed = comp.compress(chunk)
            if packed:
                out.write(packed)

    for rel, full in found:
        try:
            st = os.stat(full, follow_symlinks=False)
        except OSError as exc:
            sys.stderr.write(f"skip {rel}: {exc}\n")
            continue
        prev = known.get(rel)
        if prev is not None and prev[0] == st.st_size and prev[1] == st.st_mtime_ns:
            if st.st_mtime_ns < recent_cutoff:
                continue
            try:
                with open(full, "rb") as handle:
                    data = handle.read()
            except OSError as exc:
                sys.stderr.write(f"skip {rel}: {exc}\n")
                continue
            if hashlib.sha256(data).hexdigest() == prev[2]:
                continue
        else:
            try:
                with open(full, "rb") as handle:
                    data = handle.read()
            except OSError as exc:
                sys.stderr.write(f"skip {rel}: {exc}\n")
                continue

        header = json.dumps(
            {"p": rel, "m": st.st_mtime_ns, "s": len(data)},
            separators=(",", ":"),
        ).encode("utf-8")
        send(struct.pack(">I", len(header)))
        send(header)
        send(data)

    send(struct.pack(">I", 0))
    tail = comp.flush()
    if tail:
        out.write(tail)
    out.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
