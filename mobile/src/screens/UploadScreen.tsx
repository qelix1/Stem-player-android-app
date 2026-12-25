import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";

import {
  checkHealth,
  createJob,
  normalizeBaseUrl,
  StemName,
} from "../api/client";
import { useJobPolling } from "../hooks/useJobPolling";

interface PickedFile {
  uri: string;
  name: string;
  size?: number;
  mimeType?: string | null;
}

export interface CompletedJobPayload {
  jobId: string;
  trackName: string;
  stems: Record<StemName, string>;
}

interface UploadScreenProps {
  apiUrl: string;
  onApiUrlChange: (url: string) => void;
  onJobDone: (payload: CompletedJobPayload) => void;
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} МБ`;
}

export function UploadScreen({
  apiUrl,
  onApiUrlChange,
  onJobDone,
}: UploadScreenProps) {
  const [pickedFile, setPickedFile] = useState<PickedFile | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [healthState, setHealthState] = useState<
    "idle" | "checking" | "ok" | "fail"
  >("idle");

  const { job, networkWarning, error: pollError, isPolling } = useJobPolling(
    apiUrl,
    jobId
  );

  useEffect(() => {
    if (job?.status === "done" && job.stems && jobId) {
      const payload: CompletedJobPayload = {
        jobId,
        trackName: pickedFile?.name ?? "Трек",
        stems: job.stems,
      };
      setJobId(null);
      onJobDone(payload);
    }
  }, [job, jobId, onJobDone, pickedFile]);

  const handleCheckHealth = async () => {
    setHealthState("checking");
    const ok = await checkHealth(apiUrl);
    setHealthState(ok ? "ok" : "fail");
  };

  const handlePickFile = async () => {
    setUploadError(null);
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: "audio/*",
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.length) {
        return;
      }
      const asset = res.assets[0];
      setPickedFile({
        uri: asset.uri,
        name: asset.name,
        size: asset.size,
        mimeType: asset.mimeType,
      });
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Не удалось выбрать файл"
      );
    }
  };

  const handleUpload = async () => {
    if (!pickedFile) return;
    const cleanUrl = normalizeBaseUrl(apiUrl);
    if (!cleanUrl) {
      setUploadError("Укажите адрес сервера API");
      return;
    }

    setUploadError(null);
    setUploading(true);
    try {
      const created = await createJob(cleanUrl, {
        uri: pickedFile.uri,
        name: pickedFile.name,
        mimeType: pickedFile.mimeType,
      });
      setJobId(created.job_id);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Ошибка загрузки файла"
      );
    } finally {
      setUploading(false);
    }
  };

  const handleCancelPolling = () => {
    setJobId(null);
    setUploadError(null);
  };

  const progress = job?.progress ?? 0;
  const statusLabel =
    job?.status === "processing"
      ? `Разделение трека: ${progress}%`
      : "В очереди на обработку...";
  const busy = uploading || isPolling;
  const combinedError = uploadError ?? pollError;

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>Stem Player</Text>
      <Text style={styles.subtitle}>
        Разделение трека на вокал, ударные, бас и инструменты
      </Text>

      <View style={styles.card}>
        <Text style={styles.label}>Адрес API-сервера</Text>
        <View style={styles.urlRow}>
          <TextInput
            style={styles.input}
            value={apiUrl}
            onChangeText={(text) => {
              onApiUrlChange(text);
              setHealthState("idle");
            }}
            placeholder="http://192.168.1.10:8000"
            placeholderTextColor="#667085"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
          />
          <Pressable
            style={[styles.secondaryBtn, busy && styles.disabled]}
            onPress={handleCheckHealth}
            disabled={busy || healthState === "checking"}
          >
            <Text style={styles.secondaryBtnText}>
              {healthState === "checking" ? "..." : "Ping"}
            </Text>
          </Pressable>
        </View>
        <Text style={styles.hint}>
          Эмулятор: http://10.0.2.2:8000 • Wi-Fi: http://&lt;IP_ПК&gt;:8000
        </Text>
        {healthState === "ok" && (
          <Text style={styles.healthOk}>Сервер доступен (/health OK)</Text>
        )}
        {healthState === "fail" && (
          <Text style={styles.healthFail}>
            Сервер не отвечает. Проверьте IP, порт 8000 и Wi-Fi.
          </Text>
        )}
      </View>

      <View style={styles.card}>
        <Text style={styles.label}>Аудиофайл</Text>
        <Pressable
          style={[styles.secondaryBtnWide, busy && styles.disabled]}
          onPress={handlePickFile}
          disabled={busy}
        >
          <Text style={styles.secondaryBtnText}>
            {pickedFile ? "Выбрать другой файл" : "Выбрать аудиофайл"}
          </Text>
        </Pressable>

        {pickedFile && (
          <View style={styles.fileInfo}>
            <Text style={styles.fileName} numberOfLines={2}>
              {pickedFile.name}
            </Text>
            {pickedFile.size ? (
              <Text style={styles.fileMeta}>
                {formatFileSize(pickedFile.size)}
              </Text>
            ) : null}
          </View>
        )}

        <Pressable
          style={[
            styles.primaryBtn,
            (!pickedFile || busy) && styles.disabled,
          ]}
          onPress={handleUpload}
          disabled={!pickedFile || busy}
        >
          {uploading ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.primaryBtnText}>Разделить на стемы</Text>
          )}
        </Pressable>
      </View>

      {isPolling && (
        <View style={styles.card}>
          <View style={styles.progressHeader}>
            <Text style={styles.statusText}>{statusLabel}</Text>
            <ActivityIndicator color="#60A5FA" size="small" />
          </View>
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                { width: `${Math.max(4, Math.min(progress, 100))}%` },
              ]}
            />
          </View>
          {jobId && (
            <Text style={styles.jobIdText} numberOfLines={1}>
              Job ID: {jobId}
            </Text>
          )}
          {networkWarning && (
            <Text style={styles.warningText}>{networkWarning}</Text>
          )}
          <Pressable
            style={styles.cancelBtn}
            onPress={handleCancelPolling}
          >
            <Text style={styles.cancelBtnText}>Отменить ожидание</Text>
          </Pressable>
        </View>
      )}

      {combinedError && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{combinedError}</Text>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 20,
    gap: 16,
  },
  title: {
    fontSize: 28,
    fontWeight: "700",
    color: "#F8FAFC",
    marginTop: 8,
  },
  subtitle: {
    fontSize: 14,
    color: "#94A3B8",
    marginBottom: 4,
  },
  card: {
    backgroundColor: "#1A1F2B",
    borderRadius: 14,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: "#293244",
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    color: "#CBD5E1",
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  urlRow: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
  },
  input: {
    flex: 1,
    backgroundColor: "#11151E",
    color: "#F8FAFC",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: "#334155",
    fontSize: 14,
  },
  hint: {
    fontSize: 12,
    color: "#64748B",
  },
  healthOk: {
    fontSize: 13,
    color: "#4ADE80",
  },
  healthFail: {
    fontSize: 13,
    color: "#F87171",
  },
  fileInfo: {
    backgroundColor: "#11151E",
    borderRadius: 10,
    padding: 12,
    gap: 4,
  },
  fileName: {
    color: "#F1F5F9",
    fontSize: 15,
    fontWeight: "600",
  },
  fileMeta: {
    color: "#94A3B8",
    fontSize: 12,
  },
  primaryBtn: {
    backgroundColor: "#3B82F6",
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
  },
  primaryBtnText: {
    color: "#FFFFFF",
    fontWeight: "700",
    fontSize: 16,
  },
  secondaryBtn: {
    backgroundColor: "#293244",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignItems: "center",
  },
  secondaryBtnWide: {
    backgroundColor: "#293244",
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
  },
  secondaryBtnText: {
    color: "#E2E8F0",
    fontWeight: "600",
    fontSize: 14,
  },
  disabled: {
    opacity: 0.5,
  },
  progressHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  statusText: {
    color: "#F8FAFC",
    fontSize: 15,
    fontWeight: "600",
  },
  progressTrack: {
    height: 10,
    borderRadius: 5,
    backgroundColor: "#11151E",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    backgroundColor: "#3B82F6",
    borderRadius: 5,
  },
  jobIdText: {
    color: "#64748B",
    fontSize: 11,
  },
  warningText: {
    color: "#FBBF24",
    fontSize: 13,
  },
  cancelBtn: {
    alignSelf: "flex-start",
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: "#293244",
  },
  cancelBtnText: {
    color: "#CBD5E1",
    fontSize: 13,
  },
  errorBox: {
    backgroundColor: "#3B1820",
    borderColor: "#7F1D1D",
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  errorText: {
    color: "#FCA5A5",
    fontSize: 14,
  },
});
