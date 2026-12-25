import assert from "node:assert/strict";
import test from "node:test";

import {
  type AnalyserNodeLike,
  type AudioBufferLike,
  type AudioBufferSourceNodeLike,
  type AudioContextLike,
  type AudioNodeLike,
  type GainNodeLike,
  StemEngine,
} from "../src/audio/StemEngineCore.ts";

interface StartCall {
  when: number | undefined;
  offset: number | undefined;
}

class FakeSource implements AudioBufferSourceNodeLike {
  buffer: AudioBufferLike | null = null;
  onended: ((event: unknown) => void) | null | undefined = null;
  starts: StartCall[] = [];
  stopped = false;
  disconnected = false;
  connectedTo: AudioNodeLike | null = null;

  connect(dest: AudioNodeLike) {
    this.connectedTo = dest;
  }
  disconnect() {
    this.disconnected = true;
  }
  start(when?: number, offset?: number) {
    this.starts.push({ when, offset });
  }
  stop() {
    this.stopped = true;
  }
}

class FakeGain implements GainNodeLike {
  calls: Array<{ target: number; startTime: number; timeConstant: number }> = [];
  connectedTo: AudioNodeLike | null = null;
  gain = {
    value: 1,
    setTargetAtTime: (target: number, startTime: number, timeConstant: number) => {
      this.calls.push({ target, startTime, timeConstant });
      this.gain.value = target;
    },
  };
  connect(dest: AudioNodeLike) {
    this.connectedTo = dest;
  }
  disconnect() {}
}

class FakeAnalyser implements AnalyserNodeLike {
  fftSize = 2048;
  get frequencyBinCount() {
    return this.fftSize / 2;
  }
  connect() {}
  disconnect() {}
  getByteFrequencyData(array: Uint8Array) {
    array.fill(128);
  }
}

class FakeAudioContext implements AudioContextLike {
  currentTime = 10.0;
  destination: AudioNodeLike = { connect() {}, disconnect() {} };
  resumedCount = 0;
  suspendedCount = 0;
  gains: FakeGain[] = [];
  sources: FakeSource[] = [];
  decodedUrls: string[] = [];

  async decodeAudioData(url: string): Promise<AudioBufferLike> {
    this.decodedUrls.push(url);
    return { duration: 120 };
  }
  createBufferSource(): AudioBufferSourceNodeLike {
    const src = new FakeSource();
    this.sources.push(src);
    return src;
  }
  createGain(): GainNodeLike {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createAnalyser(): AnalyserNodeLike {
    return new FakeAnalyser();
  }
  async resume() {
    this.resumedCount += 1;
  }
  async suspend() {
    this.suspendedCount += 1;
  }
}

const SAMPLE_URLS = {
  vocals: "http://test/vocals",
  drums: "http://test/drums",
  bass: "http://test/bass",
  other: "http://test/other",
};

test("StemEngine starts all 4 stems synchronously with identical startAt and offset", async () => {
  const ctx = new FakeAudioContext();
  const engine = new StemEngine(() => ctx);

  await engine.load(SAMPLE_URLS);
  assert.equal(ctx.decodedUrls.length, 4);
  assert.equal(engine.getDuration(), 120);

  await engine.play();
  assert.equal(ctx.resumedCount, 1);
  assert.equal(ctx.sources.length, 4);
  for (const src of ctx.sources) {
    assert.deepEqual(src.starts, [{ when: 10.1, offset: 0 }]);
  }

  // В течение 100 мс буфера до startAt позиция не должна уходить меньше offsetSec
  assert.equal(engine.getPosition(), 0);

  // Прошло 5 секунд от startAt (10.1 -> 15.1)
  ctx.currentTime = 15.1;
  assert.ok(Math.abs(engine.getPosition() - 5.0) < 1e-6);

  // Пауза запоминает позицию и останавливает все 4 одноразовых источника
  await engine.pause();
  assert.equal(engine.isPlaying(), false);
  assert.ok(Math.abs(engine.getPosition() - 5.0) < 1e-6);
  for (const src of ctx.sources) {
    assert.equal(src.stopped, true);
    assert.equal(src.disconnected, true);
  }

  // Повторный play создаёт 4 новых источника с offset=5.0
  ctx.currentTime = 20.0;
  await engine.play();
  assert.equal(ctx.sources.length, 8);
  for (const src of ctx.sources.slice(4)) {
    assert.equal(src.starts[0].when, 20.1);
    assert.ok(Math.abs((src.starts[0].offset ?? 0) - 5.0) < 1e-6);
  }
});

test("StemEngine seek while playing restarts all stems at clamped position", async () => {
  const ctx = new FakeAudioContext();
  const engine = new StemEngine(() => ctx);

  await engine.load(SAMPLE_URLS);
  await engine.play();
  ctx.currentTime = 12.0;

  await engine.seek(45);
  assert.equal(engine.isPlaying(), true);
  assert.equal(ctx.sources.length, 8);
  for (const src of ctx.sources.slice(4)) {
    assert.deepEqual(src.starts, [{ when: 12.1, offset: 45 }]);
  }

  // Выход за границы зажимается в [0, duration]
  await engine.seek(999);
  assert.equal(engine.getPosition(), 0); // при старте на конце трека сбрасывает на 0
});

test("StemEngine mute/solo preserves user volume and uses setTargetAtTime", async () => {
  const ctx = new FakeAudioContext();
  const engine = new StemEngine(() => ctx);

  await engine.load(SAMPLE_URLS);
  // gains[0] = master, gains[1..4] = vocals, drums, bass, other
  const [, vocalsGain, drumsGain, bassGain, otherGain] = ctx.gains;

  engine.setVolume("vocals", 0.7);
  assert.equal(vocalsGain.gain.value, 0.7);
  assert.equal(vocalsGain.calls.at(-1)?.timeConstant, 0.015);

  // Mute глушит вокал, но запоминает 0.7
  engine.toggleMute("vocals");
  assert.equal(vocalsGain.gain.value, 0);
  engine.toggleMute("vocals");
  assert.equal(vocalsGain.gain.value, 0.7);

  // Solo на ударных глушит все остальные дорожки
  engine.toggleSolo("drums");
  assert.equal(drumsGain.gain.value, 1);
  assert.equal(vocalsGain.gain.value, 0);
  assert.equal(bassGain.gain.value, 0);
  assert.equal(otherGain.gain.value, 0);

  // Снятие solo возвращает прежние значения (включая 0.7 для вокала)
  engine.toggleSolo("drums");
  assert.equal(vocalsGain.gain.value, 0.7);
  assert.equal(bassGain.gain.value, 1);
});

test("StemEngine handles natural track end vs manual stop and dispose", async () => {
  const ctx = new FakeAudioContext();
  const engine = new StemEngine(() => ctx);

  await engine.load(SAMPLE_URLS);
  await engine.play();

  const primarySource = ctx.sources.find((s) => typeof s.onended === "function");
  assert.ok(primarySource);
  primarySource?.onended?.({});

  assert.equal(engine.isPlaying(), false);
  assert.equal(engine.getPosition(), 0);

  await engine.dispose();
  assert.equal(ctx.suspendedCount, 1);
  assert.equal(engine.getSnapshot().loaded, false);
});
