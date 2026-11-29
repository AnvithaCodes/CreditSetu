"""Download the pinned optional non-commercial, offline NLLB translation bundle."""

from hashlib import sha1, sha256
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
DESTINATION = ROOT / "tools" / "translation" / "nllb"
MODEL_REV = "9e63a771e9ec358ef812d2ea149d97e16d5f8cee"
SOURCE = "https://huggingface.co/mydubber-org/nllb-200-distilled-600M-ct2-int8"
# Small tracked files use Git blob object IDs. LFS files use raw SHA-256.
FILES = {
    "LICENSE": (19347, "fe463e0f7888bbf8b82e42d55f5743508ddafb7e"),
    "config.json": (233, "5875dd832fcb028f0f3b82c552832c5187d45d2a"),
    "shared_vocabulary.json": (6177383, "71802cef9e4f80822578d924bb5370d05cba24e8"),
    "sentencepiece.bpe.model": (
        4852054, "14bb8dfb35c0ffdea7bc01e56cea38b9e3d5efcdcb9c251d6b40538e1aab555a",
    ),
    "model.bin": (
        619704329, "2dd4860e679616ff223f46b7d8262d816996a7f25aea0adc39836131b1ef8558",
    ),
}


def verify(path: Path, size: int, digest: str) -> bool:
    if not path.is_file() or path.stat().st_size != size:
        return False
    hashed = sha256() if len(digest) == 64 else sha1(f"blob {size}\0".encode())
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hashed.update(chunk)
    return hashed.hexdigest() == digest


def download(name: str, size: int, digest: str) -> None:
    path = DESTINATION / name
    if verify(path, size, digest):
        return
    pending = DESTINATION / (name + ".download")
    print(f"Downloading {name} ({size:,} bytes)", flush=True)
    url = f"{SOURCE}/resolve/{MODEL_REV}/{name}?download=true"
    for attempt in range(4):
        offset = pending.stat().st_size if pending.is_file() else 0
        if offset == size:
            break
        headers = {"Range": f"bytes={offset}-"} if 0 < offset < size else {}
        try:
            with urlopen(Request(url, headers=headers), timeout=25) as response:
                resumed = response.status == 206
                if resumed and not response.headers.get("Content-Range", "").startswith(f"bytes {offset}-"):
                    raise IOError(f"Unexpected byte range for {name}")
                with pending.open("ab" if resumed else "wb") as stream:
                    for chunk in iter(lambda: response.read(1024 * 1024), b""):
                        stream.write(chunk)
                        if stream.tell() > size:
                            raise IOError(f"{name} exceeded its expected size")
        except OSError:
            if attempt == 3:
                raise
    if not verify(pending, size, digest):
        raise ValueError(f"Checksum mismatch for {name}")
    pending.replace(path)


def main() -> None:
    print("Meta AI NLLB-200 weights are CC BY-NC 4.0. Downloading for non-commercial use.")
    DESTINATION.mkdir(parents=True, exist_ok=True)
    for name, (size, digest) in FILES.items():
        download(name, size, digest)
    print(f"Verified offline translation model in {DESTINATION}")


if __name__ == "__main__":
    main()
