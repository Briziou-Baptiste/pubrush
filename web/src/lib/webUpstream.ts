import { WEB_SESSION_COOKIE } from "./webSession";

export function webOrigin() {
  return process.env.PUBRUSH_WEB_ORIGIN || "https://pubrush.com";
}

export function webUpstream() {
  return process.env.PUBRUSH_ADMISSION_API_URL || "http://backend-service";
}

export function sessionCookieHeader(value: string | undefined) {
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? `${WEB_SESSION_COOKIE}=${value}` : undefined;
}
