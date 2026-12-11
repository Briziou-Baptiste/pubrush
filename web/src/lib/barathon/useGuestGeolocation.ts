"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarathonStatus,
  GpsTrackingStatus,
  LocalGpsPosition,
  isValidCoordinate,
  shouldTransmitLocation,
} from "./types";

export interface UseGuestGeolocationParams {
  barathonStatus: BarathonStatus | undefined;
  wsConnected: boolean;
  isTerminal: boolean;
  isRevoked: boolean;
  onTransmit: (latitude: number, longitude: number) => boolean;
}

export interface UseGuestGeolocationResult {
  optIn: boolean;
  status: GpsTrackingStatus;
  localPosition: LocalGpsPosition | null;
  lastSentAt: number | null;
  errorMessage: string | null;
  enableGps: () => void;
  disableGps: () => void;
  toggleGps: () => void;
}

/**
 * Opt-in foreground GPS geolocation hook for web barathon participants.
 *
 * Strict privacy & platform invariants:
 * - Off by default (explicit user action required).
 * - Active ONLY when ALL hold:
 *   optIn === true AND wsConnected === true AND barathonStatus === "started"
 *   AND document.visibilityState === "visible" AND navigator.onLine !== false
 *   AND !isTerminal AND !isRevoked.
 * - Immediately calls navigator.geolocation.clearWatch whenever WSS drops,
 *   tab hides, browser goes offline, session is revoked, barathon closes,
 *   or user disables sharing — completely independent of REST availability.
 * - Generation guard drops any late asynchronous browser callbacks fired after clearWatch.
 * - Hard emission rate cap (>= 5s cooldown independent of distance) + >= 10m / 15s refresh.
 * - NEVER writes GPS coordinates to localStorage, sessionStorage, cookies, or logs.
 */
export function useGuestGeolocation({
  barathonStatus,
  wsConnected,
  isTerminal,
  isRevoked,
  onTransmit,
}: UseGuestGeolocationParams): UseGuestGeolocationResult {
  const [optIn, setOptIn] = useState(false);
  const [status, setStatus] = useState<GpsTrackingStatus>("idle");
  const [localPosition, setLocalPosition] = useState<LocalGpsPosition | null>(null);
  const [lastSentAt, setLastSentAt] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [isVisible, setIsVisible] = useState<boolean>(() =>
    typeof document === "undefined"
      ? true
      : document.visibilityState !== "hidden"
  );
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false
  );

  const canWatch =
    optIn &&
    wsConnected &&
    barathonStatus === "started" &&
    isVisible &&
    isOnline &&
    !isTerminal &&
    !isRevoked;

  const canWatchRef = useRef(canWatch);
  const wsConnectedRef = useRef(wsConnected);
  const onTransmitRef = useRef(onTransmit);
  const watchIdRef = useRef<number | null>(null);
  const watchGenRef = useRef(0);
  const lastSentRef = useRef<{
    latitude: number;
    longitude: number;
    timestamp: number;
  } | null>(null);

  canWatchRef.current = canWatch;
  wsConnectedRef.current = wsConnected;
  onTransmitRef.current = onTransmit;

  const clearCurrentWatch = useCallback(() => {
    // Always bump generation so any late browser geolocation callback is ignored.
    watchGenRef.current += 1;
    if (
      watchIdRef.current !== null &&
      typeof navigator !== "undefined" &&
      navigator.geolocation
    ) {
      const id = watchIdRef.current;
      watchIdRef.current = null;
      try {
        navigator.geolocation.clearWatch(id);
      } catch {
        // Ignore browser clearWatch errors
      }
    }
  }, []);

  // Track page visibility and online/offline state
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;

    const handleVisibility = () => {
      setIsVisible(document.visibilityState !== "hidden");
    };
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Immediately stop & purge GPS on terminal state or session revocation
  useEffect(() => {
    if (isTerminal || isRevoked) {
      clearCurrentWatch();
      setOptIn(false);
      setLocalPosition(null);
      setLastSentAt(null);
      setErrorMessage(null);
      lastSentRef.current = null;
      setStatus("stopped_terminal");
    }
  }, [isTerminal, isRevoked, clearCurrentWatch]);

  const enableGps = useCallback(() => {
    if (isTerminal || isRevoked) return;

    const hasGeo =
      typeof navigator !== "undefined" &&
      typeof navigator.geolocation !== "undefined" &&
      typeof navigator.geolocation.watchPosition === "function";

    const isSecure =
      typeof window === "undefined" || window.isSecureContext !== false;

    if (!hasGeo || !isSecure) {
      setOptIn(false);
      setStatus("unavailable");
      setErrorMessage(
        !isSecure
          ? "La géolocalisation nécessite une connexion HTTPS sécurisée."
          : "La géolocalisation n'est pas disponible sur ce navigateur."
      );
      return;
    }

    setErrorMessage(null);
    setOptIn(true);
    lastSentRef.current = null;
    if (barathonStatus === "started" && wsConnectedRef.current) {
      setStatus("prompt");
    } else {
      setStatus("paused_background");
    }
  }, [barathonStatus, isTerminal, isRevoked]);

  const disableGps = useCallback(() => {
    clearCurrentWatch();
    setOptIn(false);
    setLocalPosition(null);
    setLastSentAt(null);
    setErrorMessage(null);
    lastSentRef.current = null;
    setStatus(isTerminal || isRevoked ? "stopped_terminal" : "idle");
  }, [clearCurrentWatch, isTerminal, isRevoked]);

  const toggleGps = useCallback(() => {
    if (optIn) {
      disableGps();
    } else {
      enableGps();
    }
  }, [optIn, disableGps, enableGps]);

  // Manage navigator.geolocation.watchPosition lifecycle strictly gated by canWatch (incl. wsConnected)
  useEffect(() => {
    if (!canWatch) {
      clearCurrentWatch();
      if (!wsConnected) {
        // Clear live local marker on WSS disconnect so no stale active position lingers
        setLocalPosition(null);
      }
      if (optIn && !isTerminal && !isRevoked) {
        setStatus("paused_background");
      }
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.geolocation ||
      typeof navigator.geolocation.watchPosition !== "function"
    ) {
      setStatus("unavailable");
      setOptIn(false);
      return;
    }

    setStatus((prev) => (prev === "active" ? "active" : "prompt"));
    const currentGen = ++watchGenRef.current;

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        // Drop any late callback fired after clearWatch, WSS loss, background, or closure
        if (
          currentGen !== watchGenRef.current ||
          !canWatchRef.current ||
          !wsConnectedRef.current
        ) {
          return;
        }

        const lat = position?.coords?.latitude;
        const lng = position?.coords?.longitude;
        if (!isValidCoordinate(lat, lng)) return;

        const now = Date.now();
        const nextPos: LocalGpsPosition = {
          latitude: lat,
          longitude: lng,
          accuracy:
            typeof position.coords.accuracy === "number" &&
            Number.isFinite(position.coords.accuracy)
              ? Math.round(position.coords.accuracy)
              : null,
          timestamp: now,
        };

        setLocalPosition(nextPos);
        setStatus("active");
        setErrorMessage(null);

        if (
          wsConnectedRef.current &&
          shouldTransmitLocation(lastSentRef.current, nextPos, now)
        ) {
          const sent = onTransmitRef.current(nextPos.latitude, nextPos.longitude);
          if (sent) {
            lastSentRef.current = {
              latitude: nextPos.latitude,
              longitude: nextPos.longitude,
              timestamp: now,
            };
            setLastSentAt(now);
          }
        }
      },
      (err) => {
        if (currentGen !== watchGenRef.current || !canWatchRef.current) {
          return;
        }
        const code = err?.code;
        if (code === 1) {
          // PERMISSION_DENIED
          clearCurrentWatch();
          setOptIn(false);
          setLocalPosition(null);
          setLastSentAt(null);
          lastSentRef.current = null;
          setStatus("denied");
          setErrorMessage(
            "Autorisation GPS refusée. Tu peux continuer la soirée sans problème avec la liste des bars et les itinéraires."
          );
        } else if (code === 2) {
          setStatus("error");
          setErrorMessage(
            "Position GPS temporairement indisponible (intérieur ou sous-sol)."
          );
        } else {
          setErrorMessage(
            "Acquisition du signal GPS en cours… déplace-toi près d'une fenêtre ou à l'extérieur."
          );
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5_000,
        timeout: 15_000,
      }
    );

    watchIdRef.current = watchId;

    return () => {
      clearCurrentWatch();
    };
  }, [canWatch, wsConnected, optIn, isTerminal, isRevoked, clearCurrentWatch]);

  return {
    optIn,
    status,
    localPosition,
    lastSentAt,
    errorMessage,
    enableGps,
    disableGps,
    toggleGps,
  };
}
