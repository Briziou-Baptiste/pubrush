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
 * - Active ONLY when: optIn === true AND barathonStatus === "started"
 *   AND document.visibilityState === "visible" AND navigator.onLine !== false
 *   AND !isTerminal AND !isRevoked.
 * - Immediately calls navigator.geolocation.clearWatch when hidden, offline,
 *   revoked, terminated, disabled, or unmounted.
 * - Throttled emission (>= 8 s or >= 10 m) over WebSocket ONLY when wsConnected.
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

  const wsConnectedRef = useRef(wsConnected);
  const onTransmitRef = useRef(onTransmit);
  const watchIdRef = useRef<number | null>(null);
  const lastSentRef = useRef<{
    latitude: number;
    longitude: number;
    timestamp: number;
  } | null>(null);

  useEffect(() => {
    wsConnectedRef.current = wsConnected;
  }, [wsConnected]);

  useEffect(() => {
    onTransmitRef.current = onTransmit;
  }, [onTransmit]);

  const clearCurrentWatch = useCallback(() => {
    if (
      watchIdRef.current !== null &&
      typeof navigator !== "undefined" &&
      navigator.geolocation
    ) {
      try {
        navigator.geolocation.clearWatch(watchIdRef.current);
      } catch {
        // Ignore browser clearWatch errors
      }
      watchIdRef.current = null;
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
    if (barathonStatus === "started") {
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

  const canWatch =
    optIn &&
    barathonStatus === "started" &&
    isVisible &&
    isOnline &&
    !isTerminal &&
    !isRevoked;

  // Manage navigator.geolocation.watchPosition lifecycle
  useEffect(() => {
    if (!canWatch) {
      clearCurrentWatch();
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

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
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
          // POSITION_UNAVAILABLE
          setStatus("error");
          setErrorMessage(
            "Position GPS temporairement indisponible (intérieur ou sous-sol)."
          );
        } else {
          // TIMEOUT or transient error: keep watching quietly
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
  }, [canWatch, optIn, isTerminal, isRevoked, clearCurrentWatch]);

  // Immediately re-broadcast fresh position when WebSocket recovers while GPS is active
  useEffect(() => {
    if (!wsConnected || !canWatch || !localPosition) return;
    const now = Date.now();
    // Only send if position is fresh (< 20s) and hasn't just been sent
    if (now - localPosition.timestamp > 20_000) return;
    if (shouldTransmitLocation(lastSentRef.current, localPosition, now)) {
      const sent = onTransmitRef.current(
        localPosition.latitude,
        localPosition.longitude
      );
      if (sent) {
        lastSentRef.current = {
          latitude: localPosition.latitude,
          longitude: localPosition.longitude,
          timestamp: now,
        };
        setLastSentAt(now);
      }
    }
  }, [wsConnected, canWatch, localPosition]);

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
