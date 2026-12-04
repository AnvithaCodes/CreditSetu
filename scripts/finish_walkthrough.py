"""
Turn a recorded walk-through (frontend/scripts/record-role.mjs) into a shareable MP4 with sound
and chapters.

    python scripts/finish_walkthrough.py walkthrough/applicant.webm [--voice Heera] [--out file.mp4]

How the sound lines up: while recording, the page's speech stand-in lights a 16 px marker in the
bottom-right corner for exactly as long as each sentence is "spoken" (magenta and green alternate),
and chapter cards light it cyan. This script reads that corner frame by frame, so the times come from
the video itself (Playwright's video clock can drift from wall time). Each logged sentence is spoken
with a Windows voice (scripts/tts_windows.ps1), fitted to its marker's length, and mixed in. The
marker corner is then covered with a 16 px patch of the neighbouring pixels.

ffmpeg: FFMPEG env var, else imageio-ffmpeg, else ffmpeg on PATH.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def ffmpeg() -> str:
    if os.getenv("FFMPEG"):
        return os.environ["FFMPEG"]
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        found = shutil.which("ffmpeg")
        if not found:
            sys.exit("ffmpeg not found: set FFMPEG or pip install imageio-ffmpeg")
        return found


def marker_segments(ff: str, video: Path) -> list[tuple[str, float, float]]:
    """(kind, start, end) for each run of marker frames: speech (alternating colours) or chapter."""
    cmd = [ff, "-hide_banner", "-i", str(video), "-vf",
           "crop=10:10:iw-13:ih-13,signalstats,metadata=print:file=-", "-f", "null", "-"]
    out = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
    frames, t, u = [], None, None
    for line in out.splitlines():
        if line.startswith("frame:"):
            m = re.search(r"pts_time:([0-9.]+)", line)
            t = float(m.group(1)) if m else None
        elif "lavfi.signalstats.UAVG=" in line:
            u = float(line.split("=")[1])
        elif "lavfi.signalstats.VAVG=" in line and t is not None and u is not None:
            v = float(line.split("=")[1])
            kind = ("magenta" if u > 185 and v > 200 else "green" if u < 85 and v < 75
                    else "cyan" if u > 150 and v < 60 else None)
            frames.append((t, kind))
    segments, current = [], None
    for t, kind in frames:
        if current and kind == current[0]:
            current[2] = t
            continue
        if current:
            segments.append(tuple(current))
        current = [kind, t, t] if kind else None
    if current:
        segments.append(tuple(current))
    frame = 1 / 25
    return [("chapter" if k == "cyan" else "speech", s, e + frame) for k, s, e in segments if e - s >= frame]


def speak(lines: list[str], voice: str, work: Path) -> list[Path]:
    tsv = work / "lines.tsv"
    tsv.write_text("\n".join(f"s{i}\t{text}" for i, text in enumerate(lines)) + "\n", encoding="utf-8")
    subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT / "scripts" / "tts_windows.ps1"),
                    "-InFile", str(tsv), "-OutDir", str(work), "-Voice", voice], check=True, capture_output=True)
    return [work / f"s{i}.wav" for i in range(len(lines))]


def wav_seconds(path: Path) -> float:
    with wave.open(str(path)) as w:
        return w.getnframes() / w.getframerate()


def atempo_chain(factor: float) -> str:
    parts = []
    while factor > 2.0:
        parts.append("atempo=2.0")
        factor /= 2.0
    while factor < 0.5:
        parts.append("atempo=0.5")
        factor /= 0.5
    parts.append(f"atempo={factor:.4f}")
    return ",".join(parts)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video", type=Path)
    ap.add_argument("--voice", default="Heera", help="Windows voice name (default Heera, English (India))")
    ap.add_argument("--out", type=Path)
    a = ap.parse_args(argv)
    ff = ffmpeg()
    video = a.video.resolve()
    logged = json.loads(video.with_suffix("").with_suffix(".log.json").read_text(encoding="utf-8")) \
        if video.with_suffix(".log.json").exists() else json.loads(Path(str(video)[:-5] + ".log.json").read_text(encoding="utf-8"))
    entries = logged["log"]
    speech = [e for e in entries if e["kind"] == "speech"]
    chapters = [e for e in entries if e["kind"] == "chapter"]
    segments = marker_segments(ff, video)
    seg_speech = [s for s in segments if s[0] == "speech"]
    seg_chapters = [s for s in segments if s[0] == "chapter"]
    print(f"markers: {len(seg_speech)} speech (logged {len(speech)}), {len(seg_chapters)} chapters (logged {len(chapters)})")
    out = a.out or video.with_suffix(".mp4")
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        pairs = list(zip(speech, seg_speech))
        inputs, filters = ["-i", str(video)], []
        if pairs:
            clips = speak([p[0]["text"] for p in pairs], a.voice, work)
            for i, ((entry, (_, start, end)), clip) in enumerate(zip(pairs, clips)):
                inputs += ["-i", str(clip)]
                factor = wav_seconds(clip) / max(0.5, end - start)
                delay = int(start * 1000)
                filters.append(f"[{i + 1}:a]{atempo_chain(factor)},adelay={delay}|{delay},aformat=channel_layouts=stereo[a{i}]")
            mix = "".join(f"[a{i}]" for i in range(len(pairs)))
            filters.append(f"{mix}amix=inputs={len(pairs)}:normalize=0:dropout_transition=0,aresample=44100,apad[aout]")
        # Cover the marker corner with the pixels just left of it.
        filters.append("[0:v]split[v0][v1];[v1]crop=18:18:iw-36:ih-18[patch];[v0][patch]overlay=W-18:H-18[vout]")
        cmd = [ff, "-y", "-loglevel", "error", *inputs, "-filter_complex", ";".join(filters), "-map", "[vout]"]
        if pairs:
            cmd += ["-map", "[aout]", "-c:a", "aac", "-b:a", "128k", "-shortest"]
        cmd += ["-c:v", "libx264", "-preset", "medium", "-crf", "24", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out)]
        subprocess.run(cmd, check=True)
    lines = []
    for entry, (_, start, _end) in zip(chapters, seg_chapters):
        lines.append(f"{int(start // 60):02d}:{int(start % 60):02d}  {entry['title']}")
    out.with_suffix(".chapters.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps({"video": str(out), "sentences_with_sound": len(pairs), "chapters": lines}, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
