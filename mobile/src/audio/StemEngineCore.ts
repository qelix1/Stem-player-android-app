export type StemName = "vocals" | "drums" | "bass" | "other";

const STEM_NAMES: readonly StemName[] = [
  "vocals",
  "drums",
  "bass",
  "other",
] as const;

const START_LOOKAHEAD_SEC = 0.1;
const GAIN_TIME_CONSTANT_SEC = 0.015;
const ANALYSER_FFT_SIZE = 128;

export interface AudioParamLike {
  value: number;
  setTargetAtTime(
    target: number,
    startTime: number,
    timeConstant: number
  ): unknown;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): unknown;
  disconnect(): void;
}

export interface AudioBufferLike {
  readonly duration: number;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize: number;
  readonly frequencyBinCount: number;
  getByteFrequencyData(array: Uint8Array): void;
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  onended: ((event: unknown) => void) | null | undefined;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly destination: AudioNodeLike;
  decodeAudioData(input: string): Promise<AudioBufferLike>;
  createBufferSource(): AudioBufferSourceNodeLike;
  createGain(): GainNodeLike;
  createAnalyser(): AnalyserNodeLike;
  resume(): Promise<unknown>;
  suspend(): Promise<unknown>;
}

export interface StemMixControl {
  volume: number;
  muted: boolean;
  solo: boolean;
}

export interface EngineSnapshot {
  loaded: boolean;
  isPlaying: boolean;
  duration: number;
  masterVolume: number;
  stems: Record<StemName, StemMixControl>;
}

type EngineListener = (snapshot: EngineSnapshot) => void;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function createInitialMixState(): Record<StemName, StemMixControl> {
  return {
    vocals: { volume: 1, muted: false, solo: false },
    drums: { volume: 1, muted: false, solo: false },
    bass: { volume: 1, muted: false, solo: false },
    other: { volume: 1, muted: false, solo: false },
  };
}

export class StemEngine {
  private readonly createContext: () => AudioContextLike;
  private ctx: AudioContextLike | null = null;
  private master: GainNodeLike | null = null;
  private analyser: AnalyserNodeLike | null = null;

  private buffers = new Map<StemName, AudioBufferLike>();
  private gains = new Map<StemName, GainNodeLike>();
  private sources: AudioBufferSourceNodeLike[] = [];

  private startedAtCtxTime = 0;
  private offsetSec = 0;
  private durationSec = 0;
  private playing = false;
  private loaded = false;
  private playbackGeneration = 0;

  private masterVolume = 1;
  private mixState: Record<StemName, StemMixControl> = createInitialMixState();

  private listeners = new Set<EngineListener>();
  // Очередь промисов сериализует load/play/pause/seek/dispose, исключая гонки
  private commandQueue: Promise<void> = Promise.resolve();

  constructor(createContext: () => AudioContextLike) {
    this.createContext = createContext;
  }

  private ensureGraph(): AudioContextLike {
    if (!this.ctx) {
      const ctx = this.createContext();
      const master = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = ANALYSER_FFT_SIZE;

      master.connect(analyser);
      analyser.connect(ctx.destination);

      this.ctx = ctx;
      this.master = master;
      this.analyser = analyser;

      for (const name of STEM_NAMES) {
        const gain = ctx.createGain();
        gain.connect(master);
        this.gains.set(name, gain);
      }
    }
    return this.ctx;
  }

  private enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const run = this.commandQueue.then(task);
    this.commandQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    this.listeners.forEach((listener) => listener(snapshot));
  }

  getSnapshot(): EngineSnapshot {
    return {
      loaded: this.loaded,
      isPlaying: this.playing,
      duration: this.durationSec,
      masterVolume: this.masterVolume,
      stems: {
        vocals: { ...this.mixState.vocals },
        drums: { ...this.mixState.drums },
        bass: { ...this.mixState.bass },
        other: { ...this.mixState.other },
      },
    };
  }

  subscribe(listener: EngineListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getDuration(): number {
    return this.durationSec;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getFrequencyBinCount(): number {
    return this.analyser ? this.analyser.frequencyBinCount : ANALYSER_FFT_SIZE / 2;
  }

  getFrequencyData(target: Uint8Array): void {
    if (!this.analyser || !this.playing) {
      target.fill(0);
      return;
    }
    this.analyser.getByteFrequencyData(target);
  }

  getPosition(): number {
    if (!this.playing || !this.ctx) {
      return this.offsetSec;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.startedAtCtxTime);
    return clamp(this.offsetSec + elapsed, this.offsetSec, this.durationSec);
  }

  private stopSourcesInternal(): void {
    this.playbackGeneration += 1;
    for (const src of this.sources) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Источник мог уже естественно завершиться
      }
      try {
        src.disconnect();
      } catch {
        // Уже отключён
      }
    }
    this.sources = [];
    this.playing = false;
  }

  private computeEffectiveGain(name: StemName): number {
    const anySolo = STEM_NAMES.some((stem) => this.mixState[stem].solo);
    const control = this.mixState[name];
    if (anySolo) {
      return control.solo && !control.muted ? control.volume : 0;
    }
    return control.muted ? 0 : control.volume;
  }

  private applyAllGainsSmooth(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const name of STEM_NAMES) {
      const gainNode = this.gains.get(name);
      if (gainNode) {
        gainNode.gain.setTargetAtTime(
          this.computeEffectiveGain(name),
          now,
          GAIN_TIME_CONSTANT_SEC
        );
      }
    }
    if (this.master) {
      this.master.gain.setTargetAtTime(
        this.masterVolume,
        now,
        GAIN_TIME_CONSTANT_SEC
      );
    }
  }

  private async startPlaybackInternal(): Promise<void> {
    if (this.playing || !this.loaded || this.buffers.size === 0) return;

    const ctx = this.ensureGraph();
    await ctx.resume();

    if (this.offsetSec >= this.durationSec && this.durationSec > 0) {
      this.offsetSec = 0;
    }

    const startAt = ctx.currentTime + START_LOOKAHEAD_SEC;
    const generation = ++this.playbackGeneration;
    const createdSources: AudioBufferSourceNodeLike[] = [];

    let primarySource: AudioBufferSourceNodeLike | null = null;
    let longestDuration = -1;

    for (const name of STEM_NAMES) {
      const buffer = this.buffers.get(name);
      const gain = this.gains.get(name);
      if (!buffer || !gain) continue;

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(gain);
      // Одно и то же абсолютное время startAt и offsetSec для всех стемов = точная синхронность
      src.start(startAt, this.offsetSec);
      createdSources.push(src);

      if (buffer.duration > longestDuration) {
        longestDuration = buffer.duration;
        primarySource = src;
      }
    }

    if (primarySource) {
      primarySource.onended = () => {
        // Отличаем естественное окончание трека от нашего pause()/seek()/dispose()
        if (generation !== this.playbackGeneration || !this.playing) {
          return;
        }
        this.sources = [];
        this.playing = false;
        this.offsetSec = 0;
        this.emit();
      };
    }

    this.sources = createdSources;
    this.startedAtCtxTime = startAt;
    this.playing = true;
    this.emit();
  }

  load(urls: Record<StemName, string>): Promise<void> {
    return this.enqueue(async () => {
      const ctx = this.ensureGraph();
      this.stopSourcesInternal();
      this.buffers.clear();
      this.loaded = false;
      this.offsetSec = 0;
      this.durationSec = 0;
      this.mixState = createInitialMixState();
      this.masterVolume = 1;
      this.emit();

      const entries = await Promise.all(
        STEM_NAMES.map(async (name) => {
          const buffer = await ctx.decodeAudioData(urls[name]);
          return [name, buffer] as const;
        })
      );

      let maxDuration = 0;
      for (const [name, buffer] of entries) {
        this.buffers.set(name, buffer);
        if (buffer.duration > maxDuration) {
          maxDuration = buffer.duration;
        }
      }

      this.durationSec = maxDuration;
      this.loaded = true;
      this.applyAllGainsSmooth();
      this.emit();
    });
  }

  play(): Promise<void> {
    return this.enqueue(async () => {
      await this.startPlaybackInternal();
    });
  }

  pause(): Promise<void> {
    return this.enqueue(() => {
      if (!this.playing) return;
      this.offsetSec = this.getPosition();
      this.stopSourcesInternal();
      this.emit();
    });
  }

  seek(sec: number): Promise<void> {
    return this.enqueue(async () => {
      if (!this.loaded) return;
      const wasPlaying = this.playing;
      if (wasPlaying) {
        this.stopSourcesInternal();
      }
      this.offsetSec = clamp(sec, 0, this.durationSec);
      if (wasPlaying) {
        await this.startPlaybackInternal();
      } else {
        this.emit();
      }
    });
  }

  setVolume(name: StemName, value: number): void {
    this.mixState[name].volume = clamp(value, 0, 1);
    this.applyAllGainsSmooth();
    this.emit();
  }

  setMasterVolume(value: number): void {
    this.masterVolume = clamp(value, 0, 1);
    this.applyAllGainsSmooth();
    this.emit();
  }

  toggleMute(name: StemName): void {
    this.mixState[name].muted = !this.mixState[name].muted;
    this.applyAllGainsSmooth();
    this.emit();
  }

  toggleSolo(name: StemName): void {
    this.mixState[name].solo = !this.mixState[name].solo;
    this.applyAllGainsSmooth();
    this.emit();
  }

  dispose(): Promise<void> {
    return this.enqueue(async () => {
      this.stopSourcesInternal();
      this.buffers.clear();
      this.loaded = false;
      this.offsetSec = 0;
      this.durationSec = 0;
      if (this.ctx) {
        try {
          await this.ctx.suspend();
        } catch {
          // Контекст уже приостановлен
        }
      }
      this.emit();
    });
  }
}
