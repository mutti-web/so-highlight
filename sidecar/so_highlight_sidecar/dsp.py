"""Non-verbal DSP scoring: pitch spike + ZCR (F21).

Stdlib only — no numpy/librosa. Runs on candidate-length PCM16 slices.
"""

from __future__ import annotations

import math
import wave
from array import array
from collections.abc import Mapping, Sequence
from typing import Any


def _load_slice_pcm16(path: str, start_sec: float, end_sec: float) -> tuple[int, array]:
    with wave.open(path, "rb") as handle:
        if handle.getsampwidth() != 2:
            raise ValueError("Only 16-bit PCM WAV is supported")
        channels = handle.getnchannels()
        rate = handle.getframerate()
        start_frame = max(0, int(start_sec * rate))
        end_frame = max(start_frame, int(end_sec * rate))
        handle.setpos(min(start_frame, handle.getnframes()))
        frames = handle.readframes(max(0, end_frame - start_frame))
    raw = array("h")
    raw.frombytes(frames)
    if channels == 1:
        return rate, raw
    mono = array("h")
    for index in range(0, len(raw), channels):
        chunk = raw[index : index + channels]
        if not chunk:
            continue
        mono.append(int(sum(chunk) / len(chunk)))
    return rate, mono


def zero_crossing_rate(samples: Sequence[int]) -> float:
    if len(samples) < 2:
        return 0.0
    crossings = 0
    prev = samples[0]
    for sample in samples[1:]:
        if (prev >= 0 and sample < 0) or (prev < 0 and sample >= 0):
            crossings += 1
        prev = sample
    return crossings / (len(samples) - 1)


def estimate_f0_hz(samples: Sequence[int], sample_rate: int, fmin: float = 80.0, fmax: float = 700.0) -> float:
    """Coarse autocorrelation F0. Returns 0 if unreliable."""
    n = len(samples)
    if n < 32 or sample_rate <= 0:
        return 0.0
    # Energy gate — silence has no pitch
    energy = 0.0
    for sample in samples:
        energy += float(sample) * float(sample)
    rms = math.sqrt(energy / n)
    if rms < 200.0:
        return 0.0

    mean = sum(float(s) for s in samples) / n
    centered = [float(s) - mean for s in samples]
    min_lag = max(1, int(sample_rate / fmax))
    max_lag = min(n - 2, int(sample_rate / fmin))
    if max_lag <= min_lag:
        return 0.0

    best_lag = 0
    best_corr = 0.0
    # Normalize by lag-0 energy
    r0 = sum(x * x for x in centered) or 1.0
    for lag in range(min_lag, max_lag + 1):
        corr = 0.0
        limit = n - lag
        for i in range(limit):
            corr += centered[i] * centered[i + lag]
        corr /= r0
        if corr > best_corr:
            best_corr = corr
            best_lag = lag
    if best_lag <= 0 or best_corr < 0.25:
        return 0.0
    return sample_rate / float(best_lag)


def _median(values: Sequence[float]) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) / 2.0


def pitch_spike_score(
    samples: Sequence[int],
    sample_rate: int,
    window_sec: float = 0.04,
    hop_sec: float = 0.02,
) -> float:
    if not samples or sample_rate <= 0:
        return 0.0
    window = max(16, int(sample_rate * window_sec))
    hop = max(8, int(sample_rate * hop_sec))
    f0s: list[float] = []
    for start in range(0, len(samples) - window + 1, hop):
        f0 = estimate_f0_hz(samples[start : start + window], sample_rate)
        if f0 > 0:
            f0s.append(f0)
    if len(f0s) < 3:
        return 0.0
    med = _median(f0s)
    peak = max(f0s)
    if med <= 1e-6:
        return 0.0
    ratio = peak / med
    # High absolute pitch + clear rise → scream / voice flip
    if peak >= 450 and ratio >= 1.8:
        return 1.0
    if peak >= 380 and ratio >= 1.5:
        return 0.7
    if peak >= 320 and ratio >= 1.35:
        return 0.4
    return 0.0


def zcr_spike_score(
    samples: Sequence[int],
    sample_rate: int,
    window_sec: float = 0.04,
    hop_sec: float = 0.02,
) -> float:
    if not samples or sample_rate <= 0:
        return 0.0
    window = max(16, int(sample_rate * window_sec))
    hop = max(8, int(sample_rate * hop_sec))
    rates: list[float] = []
    for start in range(0, len(samples) - window + 1, hop):
        rates.append(zero_crossing_rate(samples[start : start + window]))
    if len(rates) < 3:
        return 0.0
    med = _median(rates)
    peak = max(rates)
    delta = peak - med
    # Speech ZCR is often ~0.05–0.15; laughter / breath / frication pushes higher
    if peak >= 0.28 and delta >= 0.12:
        return 1.0
    if peak >= 0.22 and delta >= 0.08:
        return 0.7
    if peak >= 0.18 and delta >= 0.05:
        return 0.4
    return 0.0


def dsp_score_from_samples(samples: Sequence[int], sample_rate: int) -> float:
    if not samples:
        return 0.0
    pitch = pitch_spike_score(samples, sample_rate)
    zcr = zcr_spike_score(samples, sample_rate)
    return max(pitch, zcr)


def dsp_score_for_candidate(
    candidate: Mapping[str, Any],
    track_wavs: Mapping[int, str] | None,
) -> float:
    """Max DSP score across analysis tracks for the candidate time range."""
    if not track_wavs:
        return 0.0
    start = float(candidate.get("start_sec") or 0.0)
    end = float(candidate.get("end_sec") or start)
    if end <= start:
        return 0.0
    # Cap analysis length for cost (pad already included in candidates)
    if end - start > 90.0:
        end = start + 90.0
    best = 0.0
    for path in track_wavs.values():
        if not path:
            continue
        try:
            rate, samples = _load_slice_pcm16(str(path), start, end)
        except (OSError, ValueError, wave.Error):
            continue
        if not samples:
            continue
        best = max(best, dsp_score_from_samples(samples, rate))
        if best >= 1.0:
            break
    return best
