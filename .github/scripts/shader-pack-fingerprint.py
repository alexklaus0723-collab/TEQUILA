"""Print the launcher's shader pack fingerprint for a built shader-replace folder.

Mirrors bundled_fingerprint in launcher/src-tauri/src/pcsetup.rs and the
name list from launcher/src-tauri/build.rs: every shipped name that is not
retired, plus the guarded NVIDIA variant, sorted; then SHA-256 over
(name, NUL, SHA-256 of the file). The launcher compares this value with the
installed folder, so it must come from the exact files in the release.
"""
import hashlib
import os
import re
import sys

repo, pack = sys.argv[1], sys.argv[2]
retired_src = open(os.path.join(repo, "crates/larp-gpu/src/retired_shaders.rs"), encoding="utf-8").read()
retired = set(re.findall(r'"([0-9a-fA-F]{16}\.\w+)"', retired_src))
names = {"nvidia-od/191ecaed66eea3b1.compute.dxil"}
for entry in os.listdir(os.path.join(repo, "shaders/replace")):
    if "." not in entry or not os.path.isfile(os.path.join(repo, "shaders/replace", entry)):
        continue
    stem, ext = entry.rsplit(".", 1)
    ext = ext.lower()
    if ext == "hlsl":
        name = stem + ".dxil"
    elif ext in ("views", "interface", "cbvs", "srvs", "tsrvs", "tuavs"):
        name = entry
    else:
        continue
    name = name.lower()
    if name.rsplit(".", 1)[0] not in retired:
        names.add(name)
total = hashlib.sha256()
for name in sorted(names):
    with open(os.path.join(pack, name), "rb") as f:
        data = f.read()
    if not 1 <= len(data) <= 16 * 1024 * 1024:
        sys.exit(f"Invalid size for {name}")
    total.update(name.encode() + b"\0" + hashlib.sha256(data).digest())
print(total.hexdigest())
