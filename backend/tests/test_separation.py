import math
import struct
import sys
import wave

import pytest

from app.storage import STEM_NAMES
from app.worker.separation import ProgressTracker, compute_progress, separate_file, verify_device


def test_verify_device_cuda_unavailable_raises(monkeypatch):
    from types import SimpleNamespace

    fake_torch = SimpleNamespace(
        cuda=SimpleNamespace(is_available=lambda: False, get_device_name=lambda idx: "none")
    )
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    with pytest.raises(RuntimeError, match="CUDA is not available"):
        verify_device("cuda")


def test_verify_device_cpu_ok(monkeypatch):
    from types import SimpleNamespace

    fake_torch = SimpleNamespace(
        cuda=SimpleNamespace(is_available=lambda: False, get_device_name=lambda idx: "none")
    )
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    assert verify_device("cpu") == (False, None)


def test_compute_progress_single_model():
    assert compute_progress({"audio_length": 1000, "segment_offset": 0, "models": 1, "model_idx_in_bag": 0}) == 0
    assert compute_progress({"audio_length": 1000, "segment_offset": 500, "models": 1, "model_idx_in_bag": 0}) == 50
    assert compute_progress({"audio_length": 1000, "segment_offset": 1000, "models": 1, "model_idx_in_bag": 0}) == 99


def test_compute_progress_bag_of_models():
    # 4 модели в мешке (как htdemucs_ft), вторая модель (idx=1) на середине
    info = {"audio_length": 1000, "segment_offset": 500, "models": 4, "model_idx_in_bag": 1}
    assert compute_progress(info) == 37


def test_progress_tracker_monotonic_and_throttled():
    reported: list[int] = []
    tracker = ProgressTracker(on_progress=reported.append, min_step=5)

    for offset in [10, 20, 40, 60, 30, 80, 120, 200]:
        tracker({"audio_length": 1000, "segment_offset": offset, "models": 1, "model_idx_in_bag": 0})

    # 10->1% (первый репорт), 20->2%, 40->4%, 60->6% (diff=5 -> репорт),
    # 30->3% (игнор, откат), 80->8%, 120->12% (diff=6 -> репорт), 200->20% (diff=8 -> репорт)
    assert reported == [1, 6, 12, 20]
    assert tracker.current == 20


def test_api_does_not_import_torch():
    # Проверяем, что импорт API-приложения не подтягивает torch
    assert "torch" not in sys.modules


@pytest.mark.slow
def test_separate_file_short_wav(tmp_path):
    wav_path = tmp_path / "tone.wav"
    sr = 44100
    duration_sec = 5
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(sr * duration_sec):
            val = int(16000 * math.sin(2 * math.pi * 440 * i / sr))
            frames.extend(struct.pack("<hh", val, val))
        wf.writeframes(bytes(frames))

    out_dir = tmp_path / "stems"
    progress_events: list[int] = []
    stems = separate_file(
        input_path=wav_path,
        out_dir=out_dir,
        model="htdemucs",
        device="cpu",
        on_progress=progress_events.append,
    )

    assert stems == list(STEM_NAMES)
    for name in STEM_NAMES:
        stem_file = out_dir / f"{name}.mp3"
        assert stem_file.is_file()
        assert stem_file.stat().st_size > 0
