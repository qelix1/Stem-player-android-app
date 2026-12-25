import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Slider from "@react-native-community/slider";

import { STEM_NAMES, StemName } from "../api/client";
import { EngineSnapshot, stemEngine } from "../audio/StemEngine";

interface PlayerScreenProps {
  trackName: string;
  stems: Record<StemName, string>;
  onBack: () => void;
}

const STEM_META: Record<StemName, { label: string; color: string }> = {
  vocals: { label: "Вокал", color: "#F472B6" },
  drums: { label: "Ударные", color: "#FB923C" },
  bass: { label: "Бас", color: "#60A5FA" },
  other: { label: "Другое", color: "#34D399" },
};

const POSITION_TICK_MS = 150;
const SPECTRUM_BARS = 16;

function formatTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

export function PlayerScreen({ trackName, stems, onBack }: PlayerScreenProps) {
  const [snapshot, setSnapshot] = useState<EngineSnapshot>(() =>
    stemEngine.getSnapshot()
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [position, setPosition] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekPreview, setSeekPreview] = useState(0);
  const [bars, setBars] = useState<number[]>(() =>
    new Array(SPECTRUM_BARS).fill(0)
  );

  // Один заранее выделенный Uint8Array без аллокаций на каждый кадр (раздел 8.6)
  const spectrumBufferRef = useRef<Uint8Array>(
    new Uint8Array(stemEngine.getFrequencyBinCount())
  );

  useEffect(() => {
    const unsubscribe = stemEngine.subscribe(setSnapshot);
    return unsubscribe;
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);

    stemEngine
      .load(stems)
      .then(() => {
        if (!active) return;
        spectrumBufferRef.current = new Uint8Array(
          stemEngine.getFrequencyBinCount()
        );
        setPosition(0);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : "Не удалось загрузить и декодировать стемы"
        );
        setLoading(false);
      });

    return () => {
      active = false;
      // Освобождаем декодированные буферы (~340 МБ RAM) при уходе с экрана
      void stemEngine.dispose();
    };
  }, [stems]);

  // Обновление позиции и спектра раз в 150 мс
  useEffect(() => {
    const timer = setInterval(() => {
      if (!isSeeking) {
        setPosition(stemEngine.getPosition());
      }
      if (stemEngine.isPlaying()) {
        const buf = spectrumBufferRef.current;
        stemEngine.getFrequencyData(buf);
        const step = Math.max(1, Math.floor(buf.length / SPECTRUM_BARS));
        const nextBars: number[] = [];
        for (let i = 0; i < SPECTRUM_BARS; i++) {
          nextBars.push(buf[Math.min(i * step, buf.length - 1)] / 255);
        }
        setBars(nextBars);
      }
    }, POSITION_TICK_MS);

    return () => clearInterval(timer);
  }, [isSeeking]);

  const handleTogglePlay = () => {
    if (snapshot.isPlaying) {
      void stemEngine.pause();
    } else {
      void stemEngine.play();
    }
  };

  const handleRetryLoad = () => {
    setLoading(true);
    setLoadError(null);
    stemEngine
      .load(stems)
      .then(() => setLoading(false))
      .catch((err) => {
        setLoadError(
          err instanceof Error ? err.message : "Ошибка загрузки стемов"
        );
        setLoading(false);
      });
  };

  const displayPos = isSeeking ? seekPreview : position;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={onBack}>
          <Text style={styles.backBtnText}>← Новый трек</Text>
        </Pressable>
      </View>

      <Text style={styles.trackTitle} numberOfLines={2}>
        {trackName}
      </Text>

      {loading ? (
        <View style={styles.loadingCard}>
          <ActivityIndicator size="large" color="#60A5FA" />
          <Text style={styles.loadingText}>
            Скачивание и декодирование 4 стемов...
          </Text>
        </View>
      ) : loadError ? (
        <View style={styles.errorCard}>
          <Text style={styles.errorText}>{loadError}</Text>
          <Pressable style={styles.retryBtn} onPress={handleRetryLoad}>
            <Text style={styles.retryBtnText}>Повторить</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <View style={styles.spectrumCard}>
            <View style={styles.spectrumRow}>
              {bars.map((value, idx) => (
                <View
                  key={idx}
                  style={[
                    styles.spectrumBar,
                    { height: Math.max(4, Math.round(value * 44)) },
                  ]}
                />
              ))}
            </View>
          </View>

          <View style={styles.transportCard}>
            <Slider
              style={styles.seekSlider}
              minimumValue={0}
              maximumValue={Math.max(snapshot.duration, 1)}
              value={displayPos}
              minimumTrackTintColor="#3B82F6"
              maximumTrackTintColor="#334155"
              thumbTintColor="#60A5FA"
              onSlidingStart={() => {
                setIsSeeking(true);
                setSeekPreview(position);
              }}
              onValueChange={(val) => {
                if (isSeeking) {
                  setSeekPreview(val);
                }
              }}
              onSlidingComplete={(val) => {
                setIsSeeking(false);
                setPosition(val);
                void stemEngine.seek(val);
              }}
            />
            <View style={styles.timeRow}>
              <Text style={styles.timeText}>{formatTime(displayPos)}</Text>
              <Text style={styles.timeText}>
                {formatTime(snapshot.duration)}
              </Text>
            </View>

            <Pressable style={styles.playBtn} onPress={handleTogglePlay}>
              <Text style={styles.playBtnText}>
                {snapshot.isPlaying ? "Пауза" : "Играть"}
              </Text>
            </Pressable>

            <View style={styles.masterRow}>
              <Text style={styles.masterLabel}>
                Мастер ({Math.round(snapshot.masterVolume * 100)}%)
              </Text>
              <Slider
                style={styles.masterSlider}
                minimumValue={0}
                maximumValue={1}
                value={snapshot.masterVolume}
                minimumTrackTintColor="#94A3B8"
                maximumTrackTintColor="#334155"
                thumbTintColor="#E2E8F0"
                onValueChange={(val) => stemEngine.setMasterVolume(val)}
              />
            </View>
          </View>

          <View style={styles.mixerCard}>
            <Text style={styles.sectionTitle}>Микшер стемов</Text>
            {STEM_NAMES.map((name) => {
              const meta = STEM_META[name];
              const ctrl = snapshot.stems[name];
              return (
                <View key={name} style={styles.stemRow}>
                  <View style={styles.stemTopRow}>
                    <View style={styles.stemNameWrap}>
                      <View
                        style={[
                          styles.stemDot,
                          { backgroundColor: meta.color },
                        ]}
                      />
                      <Text style={styles.stemName}>{meta.label}</Text>
                      <Text style={styles.stemPercent}>
                        {Math.round(ctrl.volume * 100)}%
                      </Text>
                    </View>
                    <View style={styles.stemButtons}>
                      <Pressable
                        style={[
                          styles.msBtn,
                          ctrl.muted && styles.muteActive,
                        ]}
                        onPress={() => stemEngine.toggleMute(name)}
                      >
                        <Text
                          style={[
                            styles.msBtnText,
                            ctrl.muted && styles.msBtnTextActive,
                          ]}
                        >
                          M
                        </Text>
                      </Pressable>
                      <Pressable
                        style={[
                          styles.msBtn,
                          ctrl.solo && styles.soloActive,
                        ]}
                        onPress={() => stemEngine.toggleSolo(name)}
                      >
                        <Text
                          style={[
                            styles.msBtnText,
                            ctrl.solo && styles.msBtnTextActive,
                          ]}
                        >
                          S
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                  <Slider
                    style={styles.stemSlider}
                    minimumValue={0}
                    maximumValue={1}
                    value={ctrl.volume}
                    minimumTrackTintColor={meta.color}
                    maximumTrackTintColor="#334155"
                    thumbTintColor={meta.color}
                    onValueChange={(val) => stemEngine.setVolume(name, val)}
                  />
                </View>
              );
            })}
          </View>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 20,
    gap: 16,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
  },
  backBtn: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: "#1A1F2B",
    borderWidth: 1,
    borderColor: "#293244",
  },
  backBtnText: {
    color: "#E2E8F0",
    fontWeight: "600",
    fontSize: 14,
  },
  trackTitle: {
    fontSize: 22,
    fontWeight: "700",
    color: "#F8FAFC",
  },
  loadingCard: {
    backgroundColor: "#1A1F2B",
    borderRadius: 14,
    padding: 28,
    alignItems: "center",
    gap: 14,
    borderWidth: 1,
    borderColor: "#293244",
  },
  loadingText: {
    color: "#CBD5E1",
    fontSize: 15,
    textAlign: "center",
  },
  errorCard: {
    backgroundColor: "#3B1820",
    borderRadius: 14,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: "#7F1D1D",
  },
  errorText: {
    color: "#FCA5A5",
    fontSize: 14,
  },
  retryBtn: {
    alignSelf: "flex-start",
    backgroundColor: "#3B82F6",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
  },
  retryBtnText: {
    color: "#FFFFFF",
    fontWeight: "600",
  },
  spectrumCard: {
    backgroundColor: "#1A1F2B",
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: "#293244",
  },
  spectrumRow: {
    height: 48,
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 4,
  },
  spectrumBar: {
    flex: 1,
    backgroundColor: "#60A5FA",
    borderRadius: 3,
  },
  transportCard: {
    backgroundColor: "#1A1F2B",
    borderRadius: 14,
    padding: 16,
    gap: 10,
    borderWidth: 1,
    borderColor: "#293244",
  },
  seekSlider: {
    width: "100%",
    height: 36,
  },
  timeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  timeText: {
    color: "#94A3B8",
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  playBtn: {
    backgroundColor: "#3B82F6",
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 4,
  },
  playBtnText: {
    color: "#FFFFFF",
    fontWeight: "700",
    fontSize: 16,
  },
  masterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 6,
  },
  masterLabel: {
    color: "#CBD5E1",
    fontSize: 13,
    width: 102,
  },
  masterSlider: {
    flex: 1,
    height: 32,
  },
  mixerCard: {
    backgroundColor: "#1A1F2B",
    borderRadius: 14,
    padding: 16,
    gap: 14,
    borderWidth: 1,
    borderColor: "#293244",
  },
  sectionTitle: {
    color: "#CBD5E1",
    fontSize: 13,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  stemRow: {
    gap: 4,
  },
  stemTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  stemNameWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  stemDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  stemName: {
    color: "#F8FAFC",
    fontSize: 15,
    fontWeight: "600",
  },
  stemPercent: {
    color: "#94A3B8",
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  stemButtons: {
    flexDirection: "row",
    gap: 8,
  },
  msBtn: {
    width: 34,
    height: 30,
    borderRadius: 8,
    backgroundColor: "#11151E",
    borderWidth: 1,
    borderColor: "#334155",
    alignItems: "center",
    justifyContent: "center",
  },
  muteActive: {
    backgroundColor: "#DC2626",
    borderColor: "#EF4444",
  },
  soloActive: {
    backgroundColor: "#D97706",
    borderColor: "#F59E0B",
  },
  msBtnText: {
    color: "#94A3B8",
    fontWeight: "700",
    fontSize: 13,
  },
  msBtnTextActive: {
    color: "#FFFFFF",
  },
  stemSlider: {
    width: "100%",
    height: 34,
  },
});
