import { useEffect, useState } from "react";

import { ApiError, getJob, JobStatus, NetworkError } from "../api/client";

const POLL_INTERVAL_MS = 2500;
const NETWORK_RETRY_INTERVAL_MS = 5000;

export interface JobPollingResult {
  job: JobStatus | null;
  networkWarning: string | null;
  error: string | null;
  isPolling: boolean;
}

/**
 * Опрашивает статус задачи через цепочку setTimeout (следующий запрос стартует
 * только после ответа на предыдущий). Сетевые сбои не считаются провалом задачи:
 * показывается предупреждение и опрос продолжается с увеличенным интервалом.
 */
export function useJobPolling(
  baseUrl: string,
  jobId: string | null
): JobPollingResult {
  const [job, setJob] = useState<JobStatus | null>(null);
  const [networkWarning, setNetworkWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPolling, setIsPolling] = useState<boolean>(false);

  useEffect(() => {
    if (!jobId) {
      setJob(null);
      setNetworkWarning(null);
      setError(null);
      setIsPolling(false);
      return;
    }

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let activeController: AbortController | null = null;

    setJob(null);
    setNetworkWarning(null);
    setError(null);
    setIsPolling(true);

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      timerId = setTimeout(() => {
        void pollOnce();
      }, delayMs);
    };

    const pollOnce = async () => {
      if (cancelled) return;
      activeController = new AbortController();

      try {
        const data = await getJob(baseUrl, jobId, activeController.signal);
        if (cancelled) return;

        setJob(data);
        setNetworkWarning(null);

        if (data.status === "done") {
          setIsPolling(false);
          return;
        }
        if (data.status === "failed") {
          setError(data.error ?? "Ошибка разделения трека");
          setIsPolling(false);
          return;
        }

        scheduleNext(POLL_INTERVAL_MS);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }

        if (err instanceof ApiError) {
          // 404 / 4xx — повторять бессмысленно
          if (err.status >= 400 && err.status < 500) {
            setError(err.message);
            setIsPolling(false);
            return;
          }
          setNetworkWarning(`Сервер временно недоступен (${err.status}), повторяем...`);
          scheduleNext(NETWORK_RETRY_INTERVAL_MS);
          return;
        }

        if (err instanceof NetworkError) {
          setNetworkWarning("Нет связи с сервером — повторная попытка через 5 с...");
          scheduleNext(NETWORK_RETRY_INTERVAL_MS);
          return;
        }

        setNetworkWarning("Временная ошибка опроса — повторяем...");
        scheduleNext(NETWORK_RETRY_INTERVAL_MS);
      }
    };

    void pollOnce();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      activeController?.abort();
    };
  }, [baseUrl, jobId]);

  return { job, networkWarning, error, isPolling };
}
