import { fetchJsonWithTimeout } from "./http";
import type { BarathonDetail } from "./types";
import { sessionHeaders, WEB_API, WebApiError } from "../webSession";

export type Summary = Pick<BarathonDetail, "id" | "name" | "status" | "start_datetime" | "stops" | "created_by_user_id"> & {
  participants_count: number;
};

export async function request<T>(route: string, controller: AbortController, method = "GET", data?: object, userId?: number) {
  const csrf = method === "GET" ? {} : await sessionHeaders(controller, userId);
  const result = await fetchJsonWithTimeout<T>(WEB_API + route, {
    method, cache: "no-store", credentials: "same-origin",
    headers: { ...csrf, ...(data ? { "Content-Type": "application/json" } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  }, controller);
  if (!result.ok) throw new WebApiError(result.status);
  return result.data as T;
}
