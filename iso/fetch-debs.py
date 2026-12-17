#!/usr/bin/env python3
"""Downloads the Ubuntu packages HornbillOS needs, so the installer ISO can
install it without the internet.

    python3 -I iso/fetch-debs.py OUT_DIR INSTALLED_MANIFEST...

INSTALLED_MANIFEST: the package lists of what Ubuntu's installer puts on the
disk (the ISO's casper/*.manifest files). Only packages that are missing, or
too old to satisfy a dependency, are downloaded.

OUT_DIR gets the .deb files and a Packages index: a flat apt repository that
packaging/install.sh installs from. Trust:
  - Ubuntu's InRelease files are checked against Ubuntu's archive key (fingerprint
    pinned below), the Packages indexes against InRelease, and every .deb against
    its index entry. NodeSource's repository the same way, with NodeSource's key.
  - Nothing is installed or run here; it only writes OUT_DIR.
"""

import gzip
import hashlib
import lzma
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

ROOTS = ["acl", "samba", "wsdd-server", "avahi-daemon", "nodejs", "smartmontools"]
# Installed with --no-install-recommends (smartmontools recommends a mail server).
NO_RECOMMENDS = {"smartmontools"}
NODE_MAJOR = os.environ.get("NODE_MAJOR", "24")

UBUNTU = "http://archive.ubuntu.com/ubuntu"
UBUNTU_SECURITY = "http://security.ubuntu.com/ubuntu"
UBUNTU_KEY_URL = "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0xF6ECB3762474EDA9D21B7022871920D1991BC93C"
UBUNTU_KEY_FPR = "F6ECB3762474EDA9D21B7022871920D1991BC93C"
NODESOURCE = f"https://deb.nodesource.com/node_{NODE_MAJOR}.x"
NODESOURCE_KEY_URL = "https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key"
NODESOURCE_KEY_FPR = "6F71F525282841EEDAF851B42F59B5F99B1BE0B4"

# (base url, suite, components)
REPOS = [
    (UBUNTU, "noble", ["main", "universe"], "ubuntu"),
    (UBUNTU, "noble-updates", ["main", "universe"], "ubuntu"),
    (UBUNTU_SECURITY, "noble-security", ["main", "universe"], "ubuntu"),
    (NODESOURCE, "nodistro", ["main"], "nodesource"),
]


def log(msg: str) -> None:
    print(f"\033[1;33m==>\033[0m {msg}", flush=True)


def die(msg: str) -> None:
    print(f"\033[1;31mError:\033[0m {msg}", file=sys.stderr)
    sys.exit(1)


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "hornbillos-iso-build"})
    with urllib.request.urlopen(req, timeout=120) as res:
        return res.read()


# ---- Debian version comparison (deb-version(7)) ------------------------------


def _order(c: str) -> int:
    if c == "~":
        return -1
    if c.isdigit():
        return 0
    if c.isalpha():
        return ord(c)
    return ord(c) + 256


def _cmp_part(a: str, b: str) -> int:
    i = j = 0
    while i < len(a) or j < len(b):
        diff = 0
        while (i < len(a) and not a[i].isdigit()) or (j < len(b) and not b[j].isdigit()):
            ac = _order(a[i]) if i < len(a) and not a[i].isdigit() else 0
            bc = _order(b[j]) if j < len(b) and not b[j].isdigit() else 0
            if ac != bc:
                return -1 if ac < bc else 1
            i += 1
            j += 1
        while i < len(a) and a[i] == "0":
            i += 1
        while j < len(b) and b[j] == "0":
            j += 1
        while i < len(a) and a[i].isdigit() and j < len(b) and b[j].isdigit():
            if not diff:
                diff = (a[i] > b[j]) - (a[i] < b[j])
            i += 1
            j += 1
        if i < len(a) and a[i].isdigit():
            return 1
        if j < len(b) and b[j].isdigit():
            return -1
        if diff:
            return diff
    return 0


def _split(v: str) -> tuple[int, str, str]:
    epoch, _, rest = v.rpartition(":") if ":" in v else ("0", "", v)
    upstream, _, revision = rest.rpartition("-") if "-" in rest else (rest, "", "0")
    return int(epoch or 0), upstream, revision


def vcmp(a: str, b: str) -> int:
    ea, ua, ra = _split(a)
    eb, ub, rb = _split(b)
    if ea != eb:
        return -1 if ea < eb else 1
    return _cmp_part(ua, ub) or _cmp_part(ra, rb)


def satisfies(version: str, op: str | None, want: str | None) -> bool:
    if op is None:
        return True
    c = vcmp(version, want)
    return {"<<": c < 0, "<=": c <= 0, "=": c == 0, ">=": c >= 0, ">>": c > 0}[op]


# ---- Repository indexes -------------------------------------------------------


def verify_key(gnupg: Path, url: str, fpr: str, name: str) -> Path:
    key = gnupg / f"{name}.asc"
    key.write_bytes(fetch(url))
    out = subprocess.run(
        ["gpg", "--homedir", str(gnupg), "--batch", "--with-colons", "--show-keys", str(key)],
        capture_output=True, text=True, check=True,
    ).stdout
    fprs = [line.split(":")[9] for line in out.splitlines() if line.startswith("fpr:")]
    if not fprs or fprs[0] != fpr:
        die(f"The {name} signing key from {url} is not the expected key {fpr}")
    keyring = gnupg / f"{name}.gpg"
    subprocess.run(["gpg", "--homedir", str(gnupg), "--batch", "--yes", "--dearmor", "-o", str(keyring), str(key)], check=True)
    return keyring


def signed_release(base: str, suite: str, keyring: Path, work: Path) -> dict[str, str]:
    """Returns {path: sha256} from a verified InRelease."""
    inrelease = work / f"{suite}.InRelease"
    inrelease.write_bytes(fetch(f"{base}/dists/{suite}/InRelease"))
    plain = work / f"{suite}.Release"
    res = subprocess.run(
        ["gpgv", "--keyring", str(keyring), "--output", str(plain), str(inrelease)],
        capture_output=True, text=True,
    )
    if res.returncode != 0:
        die(f"The signature on {base}/dists/{suite}/InRelease does not check out:\n{res.stderr}")
    sums: dict[str, str] = {}
    section = None
    for line in plain.read_text().splitlines():
        if not line.startswith(" "):
            section = line.split(":")[0]
            continue
        if section == "SHA256":
            digest, _size, path = line.split()
            sums[path] = digest
    return sums


def parse_stanzas(text: str):
    for block in text.split("\n\n"):
        fields: dict[str, str] = {}
        key = None
        for line in block.splitlines():
            if line.startswith((" ", "\t")) and key:
                fields[key] += "\n" + line
            elif ":" in line:
                key, _, value = line.partition(":")
                fields[key] = value.strip()
        if "Package" in fields:
            yield fields, block.strip()


def load_indexes(gnupg: Path, work: Path) -> dict[str, list[dict]]:
    keys = {
        "ubuntu": verify_key(gnupg, UBUNTU_KEY_URL, UBUNTU_KEY_FPR, "ubuntu"),
        "nodesource": verify_key(gnupg, NODESOURCE_KEY_URL, NODESOURCE_KEY_FPR, "nodesource"),
    }
    available: dict[str, list[dict]] = {}
    for base, suite, components, keyname in REPOS:
        log(f"Reading {suite}")
        sums = signed_release(base, suite, keys[keyname], work)
        for comp in components:
            for name, unpack in (("Packages.xz", lzma.decompress), ("Packages.gz", gzip.decompress)):
                path = f"{comp}/binary-amd64/{name}"
                if path in sums:
                    break
            else:
                die(f"{suite} has no {comp}/binary-amd64 package index")
            data = fetch(f"{base}/dists/{suite}/{path}")
            if hashlib.sha256(data).hexdigest() != sums[path]:
                die(f"{base}/dists/{suite}/{path} does not match its signed checksum")
            for fields, raw in parse_stanzas(unpack(data).decode("utf-8")):
                if fields.get("Architecture") not in ("amd64", "all"):
                    continue
                # Only Node.js comes from NodeSource.
                if keyname == "nodesource" and fields["Package"] != "nodejs":
                    continue
                fields["_base"] = base
                fields["_raw"] = raw
                available.setdefault(fields["Package"], []).append(fields)
    for name in available:
        available[name].sort(key=lambda f: _VersionKey(f["Version"]), reverse=True)
    return available


class _VersionKey:
    def __init__(self, v: str) -> None:
        self.v = v

    def __lt__(self, other: "_VersionKey") -> bool:
        return vcmp(self.v, other.v) < 0


# ---- Resolving ----------------------------------------------------------------

DEP = re.compile(r"^\s*([a-z0-9][a-z0-9+.-]*)(?::[a-z0-9]+)?\s*(?:\(\s*(<<|<=|=|>=|>>)\s*([^)\s]+)\s*\))?\s*$")


def parse_deps(value: str) -> list[list[tuple[str, str | None, str | None]]]:
    groups = []
    for group in value.split(","):
        if not group.strip():
            continue
        alts = []
        for alt in group.split("|"):
            alt = re.sub(r"\[.*?\]|<.*?>", "", alt)
            m = DEP.match(alt)
            if not m:
                die(f"Cannot read the dependency {alt!r}")
            alts.append((m.group(1), m.group(2), m.group(3)))
        groups.append(alts)
    return groups


def read_installed(manifests: list[str]) -> dict[str, str]:
    """Ubuntu's casper manifests: 'pkg[:arch]<TAB>version', the layered ones as a diff ('+pkg')."""
    installed: dict[str, str] = {}
    for manifest in manifests:
        for line in Path(manifest).read_text().splitlines():
            if line.startswith(("---", "+++", "-")):
                continue
            line = line.lstrip("+")
            if "\t" not in line:
                continue
            name, version = line.split("\t", 1)
            installed[name.split(":")[0]] = version.strip()
    return installed


def resolve(available: dict[str, list[dict]], installed: dict[str, str]) -> list[dict]:
    chosen: dict[str, dict] = {}
    provides: dict[str, list[tuple[str, str | None]]] = {}  # virtual -> [(provider, version)]

    def provided_by(name: str) -> list[tuple[str, str | None]]:
        if not provides:
            for pkg, stanzas in available.items():
                for prov in parse_deps(stanzas[0].get("Provides", "")):
                    for vname, _op, ver in prov:
                        provides.setdefault(vname, []).append((pkg, ver))
        return provides.get(name, [])

    def ok(name: str, op: str | None, want: str | None) -> bool:
        """Already satisfied by an installed or chosen package (or one of their Provides)."""
        if name in chosen and satisfies(chosen[name]["Version"], op, want):
            return True
        if name in installed and satisfies(installed[name], op, want):
            return True
        for provider, pver in provided_by(name):
            if provider in chosen or provider in installed:
                if op is None or (pver is not None and satisfies(pver, op, want)):
                    return True
        return False

    def candidate(name: str, op: str | None, want: str | None) -> dict | None:
        for stanza in available.get(name, []):
            if satisfies(stanza["Version"], op, want):
                return stanza
        for provider, pver in provided_by(name):
            if available.get(provider) and (op is None or (pver is not None and satisfies(pver, op, want))):
                return available[provider][0]
        return None

    queue: list[dict] = []

    def add(stanza: dict) -> None:
        name = stanza["Package"]
        if name in chosen:
            return
        chosen[name] = stanza
        queue.append(stanza)

    for root in ROOTS:
        stanza = candidate(root, None, None)
        if stanza is None:
            die(f"{root} is not in the package archive")
        add(stanza)

    def source(s: dict) -> str:
        return s.get("Source", s["Package"]).split()[0]

    by_source: dict[str, list[str]] = {}
    for pkg, stanzas in available.items():
        if pkg in installed:
            by_source.setdefault(source(stanzas[0]), []).append(pkg)

    while queue:
        stanza = queue.pop()
        # Upgrading an installed package: packages built from the same source must
        # usually move with it (libc6 and libc-bin), and so must packages it Breaks.
        if stanza["Package"] in installed:
            for sibling in by_source.get(source(stanza), []):
                for cand in available[sibling]:
                    if cand["Version"] == stanza["Version"] and vcmp(cand["Version"], installed[sibling]) > 0:
                        add(cand)
        for alts in parse_deps(stanza.get("Breaks", "")):
            for name, op, want in alts:
                if name in installed and name not in chosen and op is not None and satisfies(installed[name], op, want):
                    newer = available.get(name, [None])[0]
                    if newer is None or satisfies(newer["Version"], op, want):
                        die(f"{stanza['Package']} breaks the installed {name}, and no fixed version is available")
                    add(newer)
        # apt installs Recommends by default; match what an online install gets.
        fields = [("Pre-Depends", True), ("Depends", True)]
        if stanza["Package"] not in NO_RECOMMENDS:
            fields.append(("Recommends", False))
        for field, required in fields:
            for alts in parse_deps(stanza.get(field, "")):
                if any(ok(*alt) for alt in alts):
                    continue
                for alt in alts:
                    pick = candidate(*alt)
                    if pick is not None:
                        add(pick)
                        break
                else:
                    if required:
                        die(f"{stanza['Package']} needs {alts}, which is not in the archive")
    return sorted(chosen.values(), key=lambda s: s["Package"])


# ---- Download -----------------------------------------------------------------


def download(stanzas: list[dict], out: Path) -> None:
    index = []
    total = 0
    for s in stanzas:
        filename = Path(s["Filename"]).name
        target = out / filename
        if not (target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == s["SHA256"]):
            data = fetch(f"{s['_base']}/{s['Filename']}")
            if hashlib.sha256(data).hexdigest() != s["SHA256"]:
                die(f"{filename} does not match its signed checksum")
            target.write_bytes(data)
        total += target.stat().st_size
        raw = re.sub(r"^Filename: .*$", f"Filename: ./{filename}", s["_raw"], flags=re.M)
        index.append(raw)
    (out / "Packages").write_text("\n\n".join(index) + "\n")
    keep = {Path(s["Filename"]).name for s in stanzas} | {"Packages", "nodesource.gpg"}
    for f in out.iterdir():
        if f.name not in keep:
            f.unlink()
    log(f"{len(stanzas)} packages, {total / 1e6:.0f} MB")


def main() -> None:
    if len(sys.argv) < 3:
        die("Usage: fetch-debs.py OUT_DIR INSTALLED_MANIFEST...")
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    installed = read_installed(sys.argv[2:])
    if len(installed) < 200:
        die("The installed-package manifests look incomplete")
    with tempfile.TemporaryDirectory(prefix="hornbill-debs-") as tmp:
        gnupg = Path(tmp) / "gnupg"
        gnupg.mkdir(mode=0o700)
        work = Path(tmp) / "work"
        work.mkdir()
        available = load_indexes(gnupg, work)
        stanzas = resolve(available, installed)
        log("Packages for an offline install: " + " ".join(s["Package"] for s in stanzas))
        download(stanzas, out)
        # NodeSource's key, so the installed server can get Node.js updates later.
        shutil.copy(gnupg / "nodesource.gpg", out / "nodesource.gpg")


if __name__ == "__main__":
    main()
