"""Write the test page's sound files (stereo WAV, 22.05 kHz). Standard library only:
python tools/make_tones.py"""
import math
import struct
import wave
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "test" / "tones"
RATE = 22050


def chord(t, notes):
    # soft chord with a gentle 1.5 Hz pulse so it is easy to listen to
    s = sum(math.sin(2 * math.pi * f * t) for f in notes) / len(notes)
    return 0.35 * s * (0.75 + 0.25 * math.sin(2 * math.pi * 1.5 * t))


A_MAJOR = (220.0, 277.18, 329.63)
D_MAJOR = (293.66, 369.99, 440.0)


def write(name, seconds, pan):
    """pan(t) -> (left gain, right gain, notes)."""
    n = int(seconds * RATE)
    frames = bytearray()
    for i in range(n):
        t = i / RATE
        gl, gr, notes = pan(t)
        v = chord(t, notes)
        edge = min(1.0, t / 0.02, (seconds - t) / 0.02)  # no clicks at the loop point
        frames += struct.pack("<hh", int(32767 * v * gl * edge), int(32767 * v * gr * edge))
    with wave.open(str(OUT / name), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(bytes(frames))


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    write("left.wav", 8, lambda t: (1, 0, A_MAJOR))
    write("right.wav", 8, lambda t: (0, 1, A_MAJOR))
    write("center.wav", 8, lambda t: (1, 1, A_MAJOR))
    # two "voices" panned hard apart, taking turns every 2 s (a badly mixed podcast)
    write("pingpong.wav", 8, lambda t: (1, 0, A_MAJOR) if int(t // 2) % 2 == 0 else (0, 1, D_MAJOR))
    # 4 s left only, then 16 s centred: goes mono, then back to stereo after the revert time
    write("left-then-center.wav", 20, lambda t: (1, 0, A_MAJOR) if t < 4 else (1, 1, D_MAJOR))
    print("tones written to", OUT)
