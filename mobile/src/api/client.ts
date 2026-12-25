export type StemName = "vocals" | "drums" | "bass" | "other";

export const STEM_NAMES: readonly StemName[] = [
  "vocals",
  "drums",
  "bass",
  "other",
] as const;

export type JobState = "queued" | "processing" | "done" | "failed";

export interface JobCreated {
  job_id: string;
}

export interface JobStatus {
  job_id: string;
  status: JobState;
  progress: number;
  stems: Record<StemName, string> | null;
  error: string | null;
}

export interface UploadAsset {
  uri: string;
  name: string;
  mimeType?: string | null;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export class NetworkError extends Error {
  constructor(message = "Нет связи с сервером") {
    super(message);
    this.name = "NetworkError";
  }
}

export function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

export function getDefaultApiBaseUrl(platformOS: string = "android"): string {
  const fromEnv =
    typeof process !== "undefined" ? process.env?.EXPO_PUBLIC_API_URL : undefined;
  if (fromEnv && fromEnv.trim().length > 0) {
    return normalizeBaseUrl(fromEnv);
  }
  return platformOS === "android"
    ? "http://10.0.2.2:8000"
    : "http://localhost:8000";
}

function extractErrorDetailFromText(status: number, text: string): string {
  try {
    const data = JSON.parse(text) as { detail?: unknown };
    if (typeof data?.detail === "string") {
      return data.detail;
    }
    if (data?.detail !== undefined) {
      return JSON.stringify(data.detail);
    }
  } catch {
    // Тело не JSON — вернём статус
  }
  return `HTTP ${status}`;
}

async function parseErrorDetail(response: Response): Promise<string> {
  try {
    return extractErrorDetailFromText(response.status, await response.text());
  } catch {
    return `HTTP ${response.status}`;
  }
}

export async function checkHealth(baseUrl: string): Promise<boolean> {
  const url = `${normalizeBaseUrl(baseUrl)}/health`;
  try {
    const response = await fetch(url);
    if (!response.ok) return false;
    const data = (await response.json()) as { status?: string };
    return data.status === "ok";
  } catch {
    return false;
  }
}

/**
 * Загружает аудиофайл через XMLHttpRequest: в Expo SDK 58+ глобальный expo/fetch
 * не поддерживает React Native-части FormData с `{ uri, name, type }`,
 * тогда как XHR отправляет их потоково через нативный OkHttp.
 */
export function createJob(
  baseUrl: string,
  asset: UploadAsset
): Promise<JobCreated> {
  const url = `${normalizeBaseUrl(baseUrl)}/api/v1/jobs`;
  const form = new FormData();
  form.append("file", {
    uri: asset.uri,
    name: asset.name,
    type: asset.mimeType ?? "audio/mpeg",
  } as unknown as Blob);

  return new Promise<JobCreated>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);

    xhr.onload = () => {
      const responseText = typeof xhr.responseText === "string" ? xhr.responseText : "";
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(responseText) as JobCreated);
        } catch {
          reject(new ApiError(xhr.status, "Некорректный JSON-ответ сервера"));
        }
      } else {
        reject(
          new ApiError(
            xhr.status,
            extractErrorDetailFromText(xhr.status, responseText)
          )
        );
      }
    };

    xhr.onerror = () => {
      reject(new NetworkError("Не удалось отправить файл: нет связи с сервером"));
    };

    xhr.ontimeout = () => {
      reject(new NetworkError("Превышено время ожидания отправки файла"));
    };

    try {
      xhr.send(form);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      reject(new NetworkError(`Ошибка отправки файла: ${detail}`));
    }
  });
}

export async function getJob(
  baseUrl: string,
  jobId: string,
  signal?: AbortSignal
): Promise<JobStatus> {
  const url = `${normalizeBaseUrl(baseUrl)}/api/v1/jobs/${encodeURIComponent(jobId)}`;

  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw err;
    }
    const detail = err instanceof Error ? err.message : "";
    throw new NetworkError(
      detail ? `Нет связи с сервером (${detail})` : "Нет связи с сервером"
    );
  }

  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorDetail(response));
  }

  return (await response.json()) as JobStatus;
}
