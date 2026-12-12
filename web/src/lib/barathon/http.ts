export const REST_TIMEOUT_MS = 8_000;

export function createAbortError(message = "The operation was aborted."): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });

    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

export interface FetchJsonOptions {
  /** Parse JSON body on 2xx responses (default: true). */
  parseSuccessBody?: boolean;
  /** Parse JSON error body on non-2xx responses inside the same timeout window (default: false). */
  parseErrorBody?: boolean;
}

export interface FetchJsonResult<T = unknown> {
  ok: boolean;
  status: number;
  headers: Response["headers"] | undefined;
  data: T | null;
}

/**
 * Executes `fetch()` AND consumes the JSON response body under ONE single
 * deadline (`timeoutMs`, default 8 s). The timer is only cleared in `finally`
 * AFTER the full response body has been consumed (or aborted), so a stalled
 * response body after headers can never hang unbounded.
 */
export async function fetchJsonWithTimeout<T = unknown>(
  url: string,
  init: RequestInit,
  controller: AbortController,
  timeoutMs = REST_TIMEOUT_MS,
  options: FetchJsonOptions = {}
): Promise<FetchJsonResult<T>> {
  const { parseSuccessBody = true, parseErrorBody = false } = options;
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const res = await raceWithSignal(
      fetch(url, { ...init, signal: controller.signal }),
      controller.signal
    );

    let data: T | null = null;
    if (res.ok) {
      if (parseSuccessBody) {
        data = await raceWithSignal(
          res.json() as Promise<T>,
          controller.signal
        );
      }
    } else if (parseErrorBody) {
      try {
        data = await raceWithSignal(
          res.json() as Promise<T>,
          controller.signal
        );
      } catch (err: unknown) {
        if (isAbortError(err) || controller.signal.aborted) {
          throw createAbortError();
        }
        // Non-JSON error body (e.g. reverse-proxy 502 HTML)
        data = null;
      }
    }

    return {
      ok: res.ok,
      status: res.status,
      headers: res.headers,
      data,
    };
  } catch (err: unknown) {
    if (controller.signal.aborted) {
      throw createAbortError();
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
