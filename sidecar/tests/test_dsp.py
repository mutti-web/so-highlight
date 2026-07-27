import math
from array import array

from so_highlight_sidecar.dsp import (
    dsp_score_from_samples,
    estimate_f0_hz,
    pitch_spike_score,
    zero_crossing_rate,
    zcr_spike_score,
)


def _sine(sample_rate: int, freq: float, duration_sec: float, amp: int = 8000) -> array:
    samples = array("h")
    n = int(sample_rate * duration_sec)
    for i in range(n):
        value = int(amp * math.sin(2.0 * math.pi * freq * i / sample_rate))
        samples.append(value)
    return samples


def test_zero_crossing_rate_sine():
    # 100Hz at 8kHz → roughly 100*2 / 8000 = 0.025 expected order
    samples = _sine(8000, 100.0, 0.2)
    rate = zero_crossing_rate(samples)
    assert 0.01 < rate < 0.05


def test_estimate_f0_near_target():
    samples = _sine(16000, 220.0, 0.1)
    f0 = estimate_f0_hz(samples, 16000)
    assert 180 <= f0 <= 260


def test_pitch_spike_score_detects_rise():
    # Steady low then jump high
    low = _sine(16000, 180.0, 0.2)
    high = _sine(16000, 520.0, 0.2)
    samples = array("h")
    samples.extend(low)
    samples.extend(high)
    assert pitch_spike_score(samples, 16000) >= 0.4


def test_zcr_spike_score_noise_burst():
    speech = _sine(16000, 150.0, 0.25, amp=4000)
    noise = array("h")
    # Alternate extremes → high ZCR
    for i in range(16000 // 4):
        noise.append(12000 if i % 2 == 0 else -12000)
    samples = array("h")
    samples.extend(speech)
    samples.extend(noise)
    assert zcr_spike_score(samples, 16000) >= 0.4


def test_dsp_score_from_samples_max_of_parts():
    samples = _sine(16000, 500.0, 0.3)
    # High steady pitch alone may not spike; mix with noise burst
    noise = array("h")
    for i in range(4000):
        noise.append(10000 if i % 2 == 0 else -10000)
    mixed = array("h")
    mixed.extend(samples)
    mixed.extend(noise)
    score = dsp_score_from_samples(mixed, 16000)
    assert 0.0 <= score <= 1.0
    assert score >= 0.4
