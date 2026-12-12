"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  AlertCircle,
  Beer,
  CheckCircle2,
  ExternalLink,
  Flag,
  List,
  LocateFixed,
  LocateOff,
  Map as MapIcon,
  MapPin,
  Navigation,
  PartyPopper,
  Radio,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Users,
  WifiOff,
} from "lucide-react";
import {
  BarathonDetail,
  BarathonPreviewByCode,
  BarathonStop,
  BarathonWSMessage,
  ClockSample,
  FriendLocation,
  GuestSession,
  MAX_CALIBRATION_RTT_MS,
  MonotonicClockTracker,
  ReconcileOutcome,
  ReconcileReason,
  ServerClockCalibration,
  WsConnectionStatus,
  applyNextStepToStops,
  computeConservativeFriendDeadline,
  findCurrentStop,
  formatRelativeFreshness,
  getExternalDirectionsUrl,
  getFriendExpiryMonoMs,
  getNextFriendExpiryDelayMs,
  isStepEventConsistentLocally,
  isTerminalBarathonStatus,
  isValidCoordinate,
  normalizeJoinCode,
  pruneStaleFriendLocations,
  sanitizeGuestSessionForStorage,
  sortStops,
} from "@/lib/barathon/types";
import {
  REST_TIMEOUT_MS,
  fetchJsonWithTimeout,
  isAbortError,
} from "@/lib/barathon/http";
import {
  BarathonWsClient,
  ImmediateCloseInfo,
  WsMessageMeta,
} from "@/lib/barathon/wsClient";
import { useGuestGeolocation } from "@/lib/barathon/useGuestGeolocation";

const GuestBarathonMap = dynamic(
  () => import("@/components/barathon/GuestBarathonMap"),
  {
    ssr: false,
    loading: () => (
      <div className="rounded-3xl bg-slate-900/70 border border-slate-800/80 h-[340px] flex items-center justify-center text-xs text-slate-400">
        Chargement de la carte…
      </div>
    ),
  }
);

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "https://api.pubrush.com";

/** Steady-state fallback poll interval when WS is healthy (60s +/-15% jitter => ~30 req/min for 30 guests on 1 IP). */
const QUIET_POLL_BASE_MS = 60_000;
const FRESHNESS_TICK_INTERVAL_MS = 10_000;

function getGuestStorageKey(code: string): string {
  return `pubrush_guest_${code}`;
}

function makeSessionKey(session: GuestSession | null): string | null {
  if (!session) return null;
  return `${session.user_id}:${session.barathon_id}:${session.token}`;
}

export default function JoinBarathonPage() {
  const params = useParams<{ code?: string }>();
  const rawCode = params?.code ? decodeURIComponent(params.code) : "";
  const code = normalizeJoinCode(rawCode);

  const [preview, setPreview] = useState<BarathonPreviewByCode | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [usernameInput, setUsernameInput] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [session, setSession] = useState<GuestSession | null>(null);
  const [stops, setStops] = useState<BarathonStop[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>("idle");
  const [terminalLocked, setTerminalLocked] = useState(false);
  const [revokedMessage, setRevokedMessage] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [activeView, setActiveView] = useState<"route" | "map">("route");
  const [friendsLocations, setFriendsLocations] = useState<
    Record<number, FriendLocation>
  >({});
  const clockTrackerRef = useRef<MonotonicClockTracker | null>(null);
  const getClockTracker = useCallback((): MonotonicClockTracker => {
    if (!clockTrackerRef.current) {
      clockTrackerRef.current = new MonotonicClockTracker();
    }
    return clockTrackerRef.current;
  }, []);
  const [monoNowMs, setMonoNowMs] = useState<number>(
    () => getClockTracker().sample().monoMs
  );
  const [wallNowMs, setWallNowMs] = useState<number>(() => Date.now());
  const pendingFriendUpdatesRef = useRef<
    Array<{
      loc: FriendLocation;
      receivedAtMonoMs: number;
      messageServerTime?: string | null;
    }>
  >([]);
  const pendingSnapshotRef = useRef<{
    locations: FriendLocation[];
    receivedAtMonoMs: number;
    messageServerTime?: string | null;
  } | null>(null);

  const wsClientRef = useRef<BarathonWsClient | null>(null);
  const mountedRef = useRef(true);
  const previewAbortRef = useRef<AbortController | null>(null);
  const reconcileAbortRef = useRef<AbortController | null>(null);
  const roleAbortRef = useRef<AbortController | null>(null);
  const joinAbortRef = useRef<AbortController | null>(null);
  const inFlightReconcileRef = useRef<{
    seq: number;
    code: string;
    sessionKey: string;
    sessionEpoch: number;
    connectionGen: number | undefined;
    stateVersion: number;
    promise: Promise<ReconcileOutcome>;
  } | null>(null);
  const reconcileSeqRef = useRef(0);
  const stateVersionRef = useRef(0);
  const sessionEpochRef = useRef(0);
  const needsCatchupReconcileRef = useRef(false);
  const hasOpenedWsOnceRef = useRef(false);
  const roleFetchedRef = useRef(false);
  const startedReconcileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const codeRef = useRef(code);
  const sessionRef = useRef<GuestSession | null>(null);
  const sessionKeyRef = useRef<string | null>(null);
  const previewRef = useRef<BarathonPreviewByCode | null>(null);
  const stopsRef = useRef<BarathonStop[]>([]);
  const terminalLockedRef = useRef(false);
  const revokedRef = useRef(false);

  codeRef.current = code;
  sessionRef.current = session;
  sessionKeyRef.current = makeSessionKey(session);
  previewRef.current = preview;
  stopsRef.current = stops;
  terminalLockedRef.current = terminalLockedRef.current || terminalLocked;
  revokedRef.current =
    !terminalLockedRef.current &&
    (revokedRef.current || revokedMessage !== null || wsStatus === "revoked");

  // Terminal status is irreversible for this session once reached.
  const isTerminal =
    terminalLocked ||
    isTerminalBarathonStatus(preview?.status) ||
    wsStatus === "closed_terminal";
  const isRevoked =
    !isTerminal && (revokedMessage !== null || wsStatus === "revoked");
  const wsConnected = wsStatus === "connected" && !isTerminal && !isRevoked;
  const isDegradedNetwork =
    !isTerminal &&
    !isRevoked &&
    (wsStatus === "offline" || wsStatus === "reconnecting");

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastMessage((current) => (current === msg ? null : current));
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  const clearPendingLocations = useCallback(() => {
    pendingFriendUpdatesRef.current = [];
    pendingSnapshotRef.current = null;
  }, []);

  const buildValidatedFriendLocation = useCallback(
    (
      loc: FriendLocation,
      monoAtReceipt: number,
      clockSync: ServerClockCalibration | null,
      messageServerTime?: string | null
    ): FriendLocation | null => {
      const timing = computeConservativeFriendDeadline(
        loc,
        monoAtReceipt,
        clockSync,
        { messageServerTime }
      );
      if (!timing) return null;
      return {
        ...loc,
        recordedAtMonoMs: timing.recordedAtMonoMs,
        expiresAtMonoMs: timing.expiresAtMonoMs,
      };
    },
    []
  );

  const clearStoredSession = useCallback((targetCode: string) => {
    if (!targetCode) return;
    try {
      localStorage.removeItem(getGuestStorageKey(targetCode));
    } catch {
      // Ignore storage removal errors
    }
  }, []);

  const abortInFlightReconcileAndRole = useCallback(() => {
    reconcileAbortRef.current?.abort();
    reconcileAbortRef.current = null;
    roleAbortRef.current?.abort();
    roleAbortRef.current = null;
    inFlightReconcileRef.current = null;
  }, []);

  const abortAllSessionRequests = useCallback(() => {
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    joinAbortRef.current?.abort();
    joinAbortRef.current = null;
    abortInFlightReconcileAndRole();
  }, [abortInFlightReconcileAndRole]);

  const isSessionContextValidForWrite = useCallback(
    (ctx: { code: string; sessionKey: string; sessionEpoch: number }) =>
      mountedRef.current &&
      codeRef.current === ctx.code &&
      sessionKeyRef.current === ctx.sessionKey &&
      sessionEpochRef.current === ctx.sessionEpoch &&
      !terminalLockedRef.current &&
      !revokedRef.current,
    []
  );

  const lockTerminalState = useCallback(
    (finalStatus: string = "stopped") => {
      terminalLockedRef.current = true;
      revokedRef.current = false;
      setTerminalLocked(true);
      sessionEpochRef.current += 1;
      stateVersionRef.current += 1;
      needsCatchupReconcileRef.current = false;
      abortAllSessionRequests();
      if (startedReconcileTimerRef.current) {
        clearTimeout(startedReconcileTimerRef.current);
        startedReconcileTimerRef.current = null;
      }
      setRevokedMessage(null);
      clearPendingLocations();
      setFriendsLocations({});
      setWsStatus("closed_terminal");
      setPreview((prev) =>
        prev
          ? {
              ...prev,
              status: isTerminalBarathonStatus(finalStatus)
                ? finalStatus
                : "stopped",
            }
          : prev
      );
      wsClientRef.current?.stopPermanent("closed_terminal");
    },
    [abortAllSessionRequests, clearPendingLocations]
  );

  const lockRevokedState = useCallback(
    (message: string, targetCode?: string) => {
      if (terminalLockedRef.current) return;
      revokedRef.current = true;
      sessionEpochRef.current += 1;
      stateVersionRef.current += 1;
      needsCatchupReconcileRef.current = false;
      abortAllSessionRequests();
      if (startedReconcileTimerRef.current) {
        clearTimeout(startedReconcileTimerRef.current);
        startedReconcileTimerRef.current = null;
      }
      setRevokedMessage(message);
      clearPendingLocations();
      setFriendsLocations({});
      setWsStatus("revoked");
      clearStoredSession(targetCode ?? codeRef.current);
      wsClientRef.current?.stopPermanent("revoked");
    },
    [abortAllSessionRequests, clearPendingLocations, clearStoredSession]
  );

  // Cleanup timers and pending requests on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionEpochRef.current += 1;
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      if (startedReconcileTimerRef.current) {
        clearTimeout(startedReconcileTimerRef.current);
      }
      abortAllSessionRequests();
    };
  }, [abortAllSessionRequests]);

  // Reset per-code state and restore guest session from localStorage on code change
  useEffect(() => {
    abortAllSessionRequests();
    sessionEpochRef.current += 1;
    stateVersionRef.current += 1;
    needsCatchupReconcileRef.current = false;
    hasOpenedWsOnceRef.current = false;
    roleFetchedRef.current = false;
    terminalLockedRef.current = false;
    revokedRef.current = false;
    setTerminalLocked(false);
    setRevokedMessage(null);
    clearPendingLocations();
    setFriendsLocations({});
    setWsStatus("idle");

    if (!code) {
      setSession(null);
      return;
    }
    try {
      const saved = localStorage.getItem(getGuestStorageKey(code));
      if (!saved) {
        setSession(null);
        return;
      }
      const parsed = JSON.parse(saved) as Partial<GuestSession>;
      if (
        typeof parsed?.token === "string" &&
        parsed.token.length > 0 &&
        typeof parsed?.username === "string" &&
        parsed.username.length > 0 &&
        typeof parsed?.user_id === "number" &&
        typeof parsed?.barathon_id === "number"
      ) {
        const cleanSession = sanitizeGuestSessionForStorage({
          token: parsed.token,
          user_id: parsed.user_id,
          username: parsed.username,
          barathon_id: parsed.barathon_id,
          barathon_name: parsed.barathon_name || "",
          assigned_role: parsed.assigned_role ?? null,
        });
        sessionRef.current = cleanSession;
        sessionKeyRef.current = makeSessionKey(cleanSession);
        setSession(cleanSession);
      } else {
        setSession(null);
      }
    } catch {
      setSession(null);
    }
  }, [code, abortAllSessionRequests, clearPendingLocations]);

  // Load public barathon preview by join code (strictly guarded against late/stale responses)
  const loadPreview = useCallback(
    async (silent = false) => {
      const codeAtStart = codeRef.current;
      if (!codeAtStart) {
        setFetchError("Code d'invitation manquant.");
        setLoading(false);
        return;
      }
      if (terminalLockedRef.current) {
        if (!silent) setLoading(false);
        return;
      }

      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const versionAtStart = stateVersionRef.current;

      try {
        if (!silent) setLoading(true);
        const res = await fetchJsonWithTimeout<
          BarathonPreviewByCode & { detail?: string }
        >(
          `${API_BASE_URL}/barathons/by-code/${encodeURIComponent(codeAtStart)}`,
          { cache: "no-store" },
          controller,
          REST_TIMEOUT_MS,
          { parseErrorBody: true }
        );

        // Discard if unmounted, code changed, or terminal state locked while request + body were in flight
        if (
          !mountedRef.current ||
          codeRef.current !== codeAtStart ||
          terminalLockedRef.current
        ) {
          return;
        }

        if (!res.ok || !res.data) {
          const detailMsg = res.data?.detail;
          if (res.status === 404) {
            throw new Error(
              detailMsg ||
                "Ce barathon n'existe pas ou ce code d'invitation est invalide."
            );
          }
          throw new Error(
            detailMsg || "Impossible de charger les informations du barathon."
          );
        }

        const data = res.data as BarathonPreviewByCode;

        // Enforce strict per-barathon session isolation
        const currentSession = sessionRef.current;
        if (currentSession && currentSession.barathon_id !== data.id) {
          clearStoredSession(codeAtStart);
          sessionEpochRef.current += 1;
          sessionRef.current = null;
          sessionKeyRef.current = null;
          setSession(null);
        }

        // Terminal status is irreversible: a late non-terminal preview can NEVER reopen a closed session.
        if (terminalLockedRef.current) {
          return;
        }

        if (isTerminalBarathonStatus(data.status)) {
          setPreview(data);
          setFetchError(null);
          setLastSyncAt(Date.now());
          if (sessionRef.current) {
            lockTerminalState(data.status);
          }
          return;
        }

        // If an authenticated session is already active and business state moved ahead via WS/REST,
        // only fill missing public metadata (creator_username) without downgrading status.
        if (
          sessionRef.current &&
          previewRef.current &&
          versionAtStart !== stateVersionRef.current
        ) {
          setPreview((prev) =>
            prev
              ? {
                  ...prev,
                  creator_username:
                    data.creator_username || prev.creator_username,
                }
              : data
          );
          return;
        }

        setPreview((prev) => {
          if (prev && isTerminalBarathonStatus(prev.status)) {
            return prev;
          }
          return data;
        });
        setFetchError(null);
        setLastSyncAt(Date.now());
      } catch (err: unknown) {
        if (isAbortError(err)) {
          return;
        }
        if (
          mountedRef.current &&
          !silent &&
          !previewRef.current &&
          codeRef.current === codeAtStart
        ) {
          setFetchError(
            err instanceof Error
              ? err.message
              : "Impossible de joindre le serveur. Vérifie ta connexion."
          );
        }
      } finally {
        if (previewAbortRef.current === controller) {
          previewAbortRef.current = null;
        }
        if (mountedRef.current && !silent && codeRef.current === codeAtStart) {
          setLoading(false);
        }
      }
    },
    [clearStoredSession, lockTerminalState]
  );

  useEffect(() => {
    void loadPreview(false);
  }, [code, loadPreview]);

  // Bounded, coalesced, epoch- & version-guarded authenticated REST reconciliation
  const reconcileBarathonState = useCallback(
    async (
      reason: ReconcileReason,
      connectionGen?: number,
      overrideSession?: GuestSession,
      overrideBarathonId?: number
    ): Promise<ReconcileOutcome> => {
      const codeAtStart = codeRef.current;
      const activeSession = overrideSession ?? sessionRef.current;
      const sessionKeyAtStart = makeSessionKey(activeSession);
      const sessionEpochAtStart = sessionEpochRef.current;
      const targetBarathonId =
        overrideBarathonId ?? activeSession?.barathon_id ?? previewRef.current?.id;

      if (
        !mountedRef.current ||
        !activeSession?.token ||
        !sessionKeyAtStart ||
        !targetBarathonId
      ) {
        return "active";
      }

      const isCloseProbe = reason === "close_1000" || reason === "close_1008";
      if (!isCloseProbe && (terminalLockedRef.current || revokedRef.current)) {
        return terminalLockedRef.current ? "terminal" : "revoked";
      }

      const versionAtStart = stateVersionRef.current;

      // Coalesce redundant concurrent reconciles ONLY for the exact same context,
      // session epoch, business state version, and compatible WS connection generation
      // (never coalesce a post-reconnect catch-up onto a pre-disconnect request).
      const existing = inFlightReconcileRef.current;
      const compatibleGen =
        existing &&
        (existing.connectionGen === connectionGen ||
          (existing.connectionGen === undefined &&
            !needsCatchupReconcileRef.current));
      if (
        existing &&
        compatibleGen &&
        reason !== "manual" &&
        reason !== "event" &&
        !isCloseProbe &&
        existing.code === codeAtStart &&
        existing.sessionKey === sessionKeyAtStart &&
        existing.sessionEpoch === sessionEpochAtStart &&
        existing.stateVersion === versionAtStart
      ) {
        return existing.promise;
      }

      abortInFlightReconcileAndRole();
      const controller = new AbortController();
      reconcileAbortRef.current = controller;
      const seq = ++reconcileSeqRef.current;
      const sessionCtx = {
        code: codeAtStart,
        sessionKey: sessionKeyAtStart,
        sessionEpoch: sessionEpochAtStart,
      };

      const runPromise = (async (): Promise<ReconcileOutcome> => {
        setReconciling(true);
        try {
          const res = await fetchJsonWithTimeout<BarathonDetail>(
            `${API_BASE_URL}/barathons/${targetBarathonId}`,
            {
              headers: {
                Authorization: `Bearer ${activeSession.token}`,
              },
              cache: "no-store",
            },
            controller,
            REST_TIMEOUT_MS,
            { parseSuccessBody: true, parseErrorBody: false }
          );

          // Discard if unmounted, code changed, session switched, or session epoch invalidated
          if (
            !mountedRef.current ||
            codeRef.current !== codeAtStart ||
            sessionKeyRef.current !== sessionKeyAtStart ||
            sessionEpochRef.current !== sessionEpochAtStart
          ) {
            return terminalLockedRef.current
              ? "terminal"
              : revokedRef.current
              ? "revoked"
              : "active";
          }

          if (res.status === 401 || res.status === 403 || res.status === 404) {
            if (terminalLockedRef.current) {
              return "terminal";
            }
            const msg =
              res.status === 404
                ? "Ce barathon a été supprimé ou n'existe plus."
                : "Ta session a expiré ou tu as été retiré de ce barathon par l'organisateur.";
            lockRevokedState(msg, codeAtStart);
            return "revoked";
          }

          if (!res.ok || !res.data) {
            return "network_error";
          }

          const detail = res.data;
          const orderedStops = sortStops(
            Array.isArray(detail.stops) ? detail.stops : []
          );

          // Terminal status from server is monotonic & irreversible: always apply.
          if (isTerminalBarathonStatus(detail.status)) {
            stopsRef.current = orderedStops;
            setStops(orderedStops);
            setLastSyncAt(Date.now());
            setPreview((prev) => ({
              id: detail.id,
              name: detail.name || prev?.name || activeSession.barathon_name,
              join_code: detail.join_code || prev?.join_code || codeAtStart,
              status: detail.status,
              start_datetime: detail.start_datetime ?? prev?.start_datetime ?? null,
              creator_username: prev?.creator_username || "Organisateur",
              stops_count: orderedStops.length,
              participants_count: Array.isArray(detail.participants)
                ? detail.participants.length
                : prev?.participants_count ?? 1,
            }));
            lockTerminalState(detail.status);
            return "terminal";
          }

          // Never reopen an already terminal or revoked session with a late non-terminal REST response.
          if (terminalLockedRef.current) {
            return "terminal";
          }
          if (revokedRef.current && reason !== "manual") {
            return "revoked";
          }

          // Re-verify session validity after awaiting headers + JSON body
          if (!isSessionContextValidForWrite(sessionCtx)) {
            return "active";
          }

          // Discard stale REST snapshot if a newer WS business event arrived while in flight,
          // or if a newer REST reconcile superseded it, or if WS connection generation moved on.
          if (
            seq !== reconcileSeqRef.current ||
            versionAtStart !== stateVersionRef.current
          ) {
            return "active";
          }
          if (
            !isCloseProbe &&
            typeof connectionGen === "number" &&
            wsClientRef.current &&
            wsClientRef.current.getConnectionGeneration() !== connectionGen
          ) {
            return "active";
          }

          stopsRef.current = orderedStops;
          needsCatchupReconcileRef.current = false;
          setStops(orderedStops);
          setLastSyncAt(Date.now());
          setPreview((prev) => {
            if (prev && isTerminalBarathonStatus(prev.status)) {
              return prev;
            }
            return {
              id: detail.id,
              name: detail.name || prev?.name || activeSession.barathon_name,
              join_code: detail.join_code || prev?.join_code || codeAtStart,
              status: detail.status || prev?.status || "planned",
              start_datetime: detail.start_datetime ?? prev?.start_datetime ?? null,
              creator_username: prev?.creator_username || "Organisateur",
              stops_count: orderedStops.length,
              participants_count: Array.isArray(detail.participants)
                ? detail.participants.length
                : prev?.participants_count ?? 1,
            };
          });

          // Only query /my-role on initial load, BARATHON_STARTED, or explicit manual sync
          // (avoids doubling REST traffic during steady-state polling for 30+ guests behind 1 IP).
          const shouldFetchRole =
            !roleFetchedRef.current ||
            reason === "started" ||
            reason === "manual";
          if (
            shouldFetchRole &&
            !isCloseProbe &&
            isSessionContextValidForWrite(sessionCtx)
          ) {
            roleAbortRef.current?.abort();
            const roleController = new AbortController();
            roleAbortRef.current = roleController;
            try {
              const roleRes = await fetchJsonWithTimeout<{
                role?: string | null;
              }>(
                `${API_BASE_URL}/barathons/${targetBarathonId}/my-role`,
                {
                  headers: {
                    Authorization: `Bearer ${activeSession.token}`,
                  },
                  cache: "no-store",
                },
                roleController,
                REST_TIMEOUT_MS,
                { parseSuccessBody: true, parseErrorBody: false }
              );

              // Strict post-await validation AFTER BOTH fetch() AND res.json() complete:
              // guarantees a revoked/terminated/switched session NEVER rewrites JWT to localStorage.
              if (
                roleController.signal.aborted ||
                !isSessionContextValidForWrite(sessionCtx)
              ) {
                return terminalLockedRef.current
                  ? "terminal"
                  : revokedRef.current
                  ? "revoked"
                  : "active";
              }

              if (
                roleRes.status === 401 ||
                roleRes.status === 403 ||
                roleRes.status === 404
              ) {
                const msg =
                  roleRes.status === 404
                    ? "Ce barathon a été supprimé ou n'existe plus."
                    : "Ta session a expiré ou tu as été retiré de ce barathon par l'organisateur.";
                lockRevokedState(msg, codeAtStart);
                return "revoked";
              }

              if (roleRes.ok) {
                roleFetchedRef.current = true;
                const nextRole = roleRes.data?.role ?? null;
                if (
                  nextRole !== (activeSession.assigned_role ?? null) &&
                  isSessionContextValidForWrite(sessionCtx)
                ) {
                  const updatedSession = sanitizeGuestSessionForStorage({
                    ...activeSession,
                    assigned_role: nextRole,
                  });
                  sessionRef.current = updatedSession;
                  sessionKeyRef.current = makeSessionKey(updatedSession);
                  setSession(updatedSession);
                  try {
                    localStorage.setItem(
                      getGuestStorageKey(codeAtStart),
                      JSON.stringify(updatedSession)
                    );
                  } catch {
                    // Ignore storage write errors
                  }
                }
              }
            } catch {
              // Ignore best-effort role fetch failures / aborts
            } finally {
              if (roleAbortRef.current === roleController) {
                roleAbortRef.current = null;
              }
            }
          }

          return "active";
        } catch (err: unknown) {
          if (isAbortError(err)) {
            if (terminalLockedRef.current) return "terminal";
            if (revokedRef.current) return "revoked";
            // Distinguish superseded abort vs timeout abort: if still current, report "network_error"
            return seq === reconcileSeqRef.current ? "network_error" : "active";
          }
          return "network_error";
        } finally {
          if (reconcileAbortRef.current === controller) {
            reconcileAbortRef.current = null;
          }
          if (inFlightReconcileRef.current?.seq === seq) {
            inFlightReconcileRef.current = null;
          }
          if (mountedRef.current && seq === reconcileSeqRef.current) {
            setReconciling(false);
          }
        }
      })();

      inFlightReconcileRef.current = {
        seq,
        code: codeAtStart,
        sessionKey: sessionKeyAtStart,
        sessionEpoch: sessionEpochAtStart,
        connectionGen,
        stateVersion: versionAtStart,
        promise: runPromise,
      };

      return runPromise;
    },
    [
      abortInFlightReconcileAndRole,
      isSessionContextValidForWrite,
      lockRevokedState,
      lockTerminalState,
    ]
  );

  // Transmit GPS coordinate over active WebSocket only
  const transmitLocation = useCallback(
    (latitude: number, longitude: number): boolean => {
      if (!wsClientRef.current) return false;
      return wsClientRef.current.sendLocation(latitude, longitude);
    },
    []
  );

  const gps = useGuestGeolocation({
    barathonStatus: preview?.status,
    wsConnected,
    isTerminal,
    isRevoked,
    onTransmit: transmitLocation,
  });

  // Handle incoming WebSocket messages (every business event advances stateVersionRef
  // and aborts older in-flight REST snapshots so stale REST data cannot overwrite WS updates).
  const handleWsMessage = useCallback(
    (msg: BarathonWSMessage, meta?: WsMessageMeta) => {
      if (terminalLockedRef.current) return;
      const currentSession = sessionRef.current;

      switch (msg.type) {
        case "BARATHON_STARTED": {
          stateVersionRef.current += 1;
          needsCatchupReconcileRef.current = true;
          abortInFlightReconcileAndRole();
          previewAbortRef.current?.abort();
          setPreview((prev) =>
            prev && !isTerminalBarathonStatus(prev.status)
              ? { ...prev, status: "started" }
              : prev
          );
          showToast("Le barathon vient de démarrer ! C'est parti 🍻");

          // Jittered reconciliation (300..2500ms) avoids 30-guest simultaneous spike on Traefik
          if (startedReconcileTimerRef.current) {
            clearTimeout(startedReconcileTimerRef.current);
          }
          const jitterMs = 300 + Math.floor(Math.random() * 2200);
          startedReconcileTimerRef.current = setTimeout(() => {
            startedReconcileTimerRef.current = null;
            if (!terminalLockedRef.current && !revokedRef.current) {
              void reconcileBarathonState(
                "started",
                wsClientRef.current?.getConnectionGeneration()
              );
            }
          }, jitterMs);
          break;
        }
        case "BARATHON_NEXT_STEP": {
          const completedId = msg.payload?.completed_stop_id;
          const consistentLocally =
            !needsCatchupReconcileRef.current &&
            isStepEventConsistentLocally(
              stopsRef.current,
              msg.payload,
              previewRef.current?.status
            );
          stateVersionRef.current += 1;
          abortInFlightReconcileAndRole();
          if (completedId) {
            const nextStops = applyNextStepToStops(stopsRef.current, completedId);
            stopsRef.current = nextStops;
            setStops(nextStops);
            setLastSyncAt(Date.now());
          }
          showToast("Nouvelle étape en cours ! 🚀");
          // Catch up missed events whenever reconnect sync wasn't completed yet or local state has a gap
          // (even if completed_stop_id already exists locally); steady-state contiguous steps stay 0-REST.
          if (!consistentLocally) {
            needsCatchupReconcileRef.current = true;
            void reconcileBarathonState(
              "event",
              wsClientRef.current?.getConnectionGeneration()
            );
          }
          break;
        }
        case "BARATHON_STOP_COMPLETED": {
          const completedId =
            msg.payload?.stop_id ?? msg.payload?.completed_stop_id;
          const consistentLocally =
            !needsCatchupReconcileRef.current &&
            isStepEventConsistentLocally(
              stopsRef.current,
              msg.payload,
              previewRef.current?.status
            );
          stateVersionRef.current += 1;
          abortInFlightReconcileAndRole();
          if (completedId) {
            const nextStops = applyNextStepToStops(stopsRef.current, completedId);
            stopsRef.current = nextStops;
            setStops(nextStops);
            setLastSyncAt(Date.now());
          }
          showToast("Étape validée ! Direction la suivante 🚀");
          if (!consistentLocally) {
            needsCatchupReconcileRef.current = true;
            void reconcileBarathonState(
              "event",
              wsClientRef.current?.getConnectionGeneration()
            );
          }
          break;
        }
        case "BARATHON_STOP_REPLACED": {
          const hadPendingCatchup = needsCatchupReconcileRef.current;
          stateVersionRef.current += 1;
          abortInFlightReconcileAndRole();
          const { new_name, old_name, stops: payloadStops } = msg.payload || {};
          if (Array.isArray(payloadStops) && payloadStops.length > 0) {
            const nextStops = sortStops(payloadStops);
            stopsRef.current = nextStops;
            setStops(nextStops);
            setLastSyncAt(Date.now());
            if (hadPendingCatchup) {
              void reconcileBarathonState(
                "event",
                wsClientRef.current?.getConnectionGeneration()
              );
            }
          } else {
            needsCatchupReconcileRef.current = true;
            void reconcileBarathonState(
              "event",
              wsClientRef.current?.getConnectionGeneration()
            );
          }
          showToast(
            old_name && new_name
              ? `Étape modifiée : "${old_name}" remplacé par "${new_name}" 🔄`
              : "Une étape du parcours a été remplacée 🔄"
          );
          break;
        }
        case "BARATHON_STOP_ADDED": {
          const hadPendingCatchup = needsCatchupReconcileRef.current;
          stateVersionRef.current += 1;
          abortInFlightReconcileAndRole();
          const { added_stop, stops: payloadStops } = msg.payload || {};
          if (Array.isArray(payloadStops) && payloadStops.length > 0) {
            const nextStops = sortStops(payloadStops);
            stopsRef.current = nextStops;
            setStops(nextStops);
            setPreview((prev) =>
              prev ? { ...prev, stops_count: nextStops.length } : prev
            );
            setLastSyncAt(Date.now());
            if (hadPendingCatchup) {
              void reconcileBarathonState(
                "event",
                wsClientRef.current?.getConnectionGeneration()
              );
            }
          } else {
            needsCatchupReconcileRef.current = true;
            void reconcileBarathonState(
              "event",
              wsClientRef.current?.getConnectionGeneration()
            );
          }
          showToast(
            `Nouvelle étape ajoutée : ${added_stop?.name || "Nouveau bar"} ➕`
          );
          break;
        }
        case "BARATHON_PARTICIPANT_JOINED": {
          const joinedUser = msg.payload?.user;
          const count = msg.payload?.participants_count;
          if (typeof count === "number") {
            setPreview((prev) =>
              prev ? { ...prev, participants_count: count } : prev
            );
          }
          if (
            joinedUser &&
            currentSession &&
            joinedUser.id !== currentSession.user_id &&
            joinedUser.username !== currentSession.username
          ) {
            showToast(`${joinedUser.username} vient de rejoindre le barathon ! 🎉`);
          }
          break;
        }
        case "FRIEND_LOCATION_UPDATE": {
          const loc = msg.payload;
          if (
            loc &&
            typeof loc.user_id === "number" &&
            loc.user_id !== currentSession?.user_id &&
            isValidCoordinate(loc.latitude, loc.longitude)
          ) {
            const sample =
              meta !== undefined
                ? { reliable: meta.clockReliable, monoMs: meta.monoNowMs }
                : getClockTracker().sample();
            if (!sample.reliable || !Number.isFinite(sample.monoMs)) {
              clearPendingLocations();
              setFriendsLocations({});
              break;
            }
            const clockSync =
              meta !== undefined
                ? meta.clockSync
                : wsClientRef.current?.getClockSync() ?? null;
            if (clockSync) {
              const validated = buildValidatedFriendLocation(
                loc,
                sample.monoMs,
                clockSync,
                msg.server_time
              );
              if (!validated) break;
              setMonoNowMs(sample.monoMs);
              setWallNowMs(Date.now());
              setFriendsLocations((prev) => ({
                ...prev,
                [loc.user_id]: validated,
              }));
            } else if (
              meta?.isCalibrationPending &&
              !meta.clockSyncUnsupported
            ) {
              const filtered = pendingFriendUpdatesRef.current.filter(
                (entry) => entry.loc.user_id !== loc.user_id
              );
              filtered.push({
                loc,
                receivedAtMonoMs: sample.monoMs,
                messageServerTime: msg.server_time ?? null,
              });
              pendingFriendUpdatesRef.current = filtered.slice(-100);
            }
          }
          break;
        }
        case "FRIENDS_LOCATIONS_SNAPSHOT": {
          // Always REPLACE (never merge) AND enforce strict conservative freshness
          const list = Array.isArray(msg.payload?.locations)
            ? msg.payload.locations
            : [];
          pendingFriendUpdatesRef.current = [];
          const sample =
            meta !== undefined
              ? { reliable: meta.clockReliable, monoMs: meta.monoNowMs }
              : getClockTracker().sample();
          if (!sample.reliable || !Number.isFinite(sample.monoMs)) {
            clearPendingLocations();
            setFriendsLocations({});
            break;
          }
          const clockSync =
            meta !== undefined
              ? meta.clockSync
              : wsClientRef.current?.getClockSync() ?? null;
          if (clockSync) {
            pendingSnapshotRef.current = null;
            setMonoNowMs(sample.monoMs);
            setWallNowMs(Date.now());
            const nextMap: Record<number, FriendLocation> = {};
            for (const loc of list) {
              if (
                loc &&
                typeof loc.user_id === "number" &&
                loc.user_id !== currentSession?.user_id &&
                isValidCoordinate(loc.latitude, loc.longitude)
              ) {
                const validated = buildValidatedFriendLocation(
                  loc,
                  sample.monoMs,
                  clockSync,
                  msg.server_time
                );
                if (validated) {
                  nextMap[loc.user_id] = validated;
                }
              }
            }
            setFriendsLocations(nextMap);
          } else if (
            meta?.isCalibrationPending &&
            !meta.clockSyncUnsupported
          ) {
            pendingSnapshotRef.current = {
              locations: list,
              receivedAtMonoMs: sample.monoMs,
              messageServerTime: msg.server_time ?? null,
            };
          } else {
            // Unreliable/uncalibrated time reference -> reject positions whose freshness cannot be guaranteed
            pendingSnapshotRef.current = null;
            setFriendsLocations({});
          }
          break;
        }
        case "FRIEND_LOCATION_EXPIRED": {
          const expiredId = msg.payload?.user_id;
          if (typeof expiredId === "number") {
            pendingFriendUpdatesRef.current =
              pendingFriendUpdatesRef.current.filter(
                (entry) => entry.loc.user_id !== expiredId
              );
            if (pendingSnapshotRef.current) {
              pendingSnapshotRef.current = {
                ...pendingSnapshotRef.current,
                locations: pendingSnapshotRef.current.locations.filter(
                  (loc) => loc?.user_id !== expiredId
                ),
              };
            }
            setFriendsLocations((prev) => {
              if (!(expiredId in prev)) return prev;
              const next = { ...prev };
              delete next[expiredId];
              return next;
            });
          }
          break;
        }
        case "BARATHON_STOPPED":
        case "BARATHON_FINISHED": {
          const nextStatus =
            msg.type === "BARATHON_FINISHED" ? "completed" : "stopped";
          lockTerminalState(nextStatus);
          showToast("Le barathon est terminé ! Merci pour la soirée 🏁");
          // Best-effort bounded final read to align exact completed stops count
          void reconcileBarathonState("close_1000");
          break;
        }
        default:
          break;
      }
    },
    [
      abortInFlightReconcileAndRole,
      buildValidatedFriendLocation,
      clearPendingLocations,
      getClockTracker,
      lockTerminalState,
      reconcileBarathonState,
      showToast,
    ]
  );

  // Synchronous close hook: cuts GPS, drops "En direct", and invalidates revoked JWT
  // BEFORE any async REST call runs (guarantees REST failure/hang cannot leak GPS or tokens).
  const handleImmediateWsClose = useCallback(
    (info: ImmediateCloseInfo) => {
      if (info.isTerminal || info.code === 1000) {
        lockTerminalState("stopped");
        return;
      }
      if (info.isRevoked || info.code === 1008) {
        lockRevokedState(
          "Ta session a expiré ou tu as été retiré de ce barathon par l'organisateur."
        );
        return;
      }
      // Abnormal drop: require a guaranteed full REST catch-up upon reconnection
      needsCatchupReconcileRef.current = true;
    },
    [lockRevokedState, lockTerminalState]
  );

  // Initial authenticated REST reconciliation when session & preview are available
  useEffect(() => {
    if (!session?.token || !preview?.id || isTerminal || isRevoked) return;
    void reconcileBarathonState("open", undefined, session, preview.id);
  }, [session?.token, preview?.id, isTerminal, isRevoked, reconcileBarathonState]);

  // Resilient WebSocket lifecycle (strictly one active client; never started if terminal/revoked)
  useEffect(() => {
    if (!session?.token || !preview?.id) return;
    if (terminalLockedRef.current || isTerminalBarathonStatus(preview.status)) {
      setFriendsLocations({});
      setWsStatus("closed_terminal");
      return;
    }
    if (revokedMessage) {
      setFriendsLocations({});
      setWsStatus("revoked");
      return;
    }

    const client = new BarathonWsClient({
      apiBaseUrl: API_BASE_URL,
      barathonId: preview.id,
      token: session.token,
      clockTracker: getClockTracker(),
      onMessage: handleWsMessage,
      onImmediateClose: handleImmediateWsClose,
      onClockDiscontinuity: (sample: ClockSample) => {
        clearPendingLocations();
        if (!sample.reliable || !Number.isFinite(sample.monoMs)) {
          setFriendsLocations({});
          return;
        }
        setMonoNowMs(sample.monoMs);
        setWallNowMs(sample.wallMs);
        setFriendsLocations((prev) =>
          pruneStaleFriendLocations(prev, sample.monoMs)
        );
      },
      onClockSyncChange: (calibration, info) => {
        if (!calibration) {
          if (
            info.reason === "unsupported" ||
            info.reason === "unreliable" ||
            info.reason === "unbounded_rtt" ||
            info.reason === "teardown" ||
            info.reason === "close" ||
            info.reason === "discontinuity"
          ) {
            clearPendingLocations();
          }
          if (info.reason === "unsupported" || info.reason === "unreliable") {
            setFriendsLocations({});
          }
          return;
        }

        const nowSample = getClockTracker().sample();
        if (!nowSample.reliable || !Number.isFinite(nowSample.monoMs)) {
          clearPendingLocations();
          setFriendsLocations({});
          return;
        }

        const pendingSnap = pendingSnapshotRef.current;
        const pendingUpdates = pendingFriendUpdatesRef.current;
        clearPendingLocations();

        setMonoNowMs(nowSample.monoMs);
        setWallNowMs(nowSample.wallMs);

        const activeSessionId = sessionRef.current?.user_id;
        setFriendsLocations((prev) => {
          let base: Record<number, FriendLocation> = pruneStaleFriendLocations(
            prev,
            nowSample.monoMs
          );

          if (info.serverClockStepped) {
            const revalidated: Record<number, FriendLocation> = {};
            for (const [key, loc] of Object.entries(base)) {
              const check = buildValidatedFriendLocation(
                loc,
                nowSample.monoMs,
                calibration
              );
              const prevExpiry = getFriendExpiryMonoMs(loc);
              if (check && prevExpiry !== null) {
                const strictExpiry = Math.min(
                  prevExpiry,
                  check.expiresAtMonoMs!
                );
                if (nowSample.monoMs < strictExpiry) {
                  revalidated[Number(key)] = {
                    ...loc,
                    expiresAtMonoMs: strictExpiry,
                    recordedAtMonoMs: Math.min(
                      loc.recordedAtMonoMs ?? check.recordedAtMonoMs!,
                      check.recordedAtMonoMs!
                    ),
                  };
                }
              }
            }
            base = revalidated;
          }

          if (
            pendingSnap &&
            nowSample.monoMs - pendingSnap.receivedAtMonoMs <=
              MAX_CALIBRATION_RTT_MS
          ) {
            const snapMap: Record<number, FriendLocation> = {};
            for (const loc of pendingSnap.locations) {
              if (
                loc &&
                typeof loc.user_id === "number" &&
                loc.user_id !== activeSessionId &&
                isValidCoordinate(loc.latitude, loc.longitude)
              ) {
                const validated = buildValidatedFriendLocation(
                  loc,
                  pendingSnap.receivedAtMonoMs,
                  calibration,
                  pendingSnap.messageServerTime
                );
                if (
                  validated &&
                  validated.expiresAtMonoMs !== undefined &&
                  nowSample.monoMs < validated.expiresAtMonoMs
                ) {
                  snapMap[loc.user_id] = validated;
                }
              }
            }
            base = snapMap;
          }

          if (pendingUpdates.length > 0) {
            let next = { ...base };
            let mutated = false;
            for (const entry of pendingUpdates) {
              if (
                nowSample.monoMs - entry.receivedAtMonoMs >
                MAX_CALIBRATION_RTT_MS
              ) {
                continue;
              }
              if (entry.loc.user_id === activeSessionId) continue;
              const validated = buildValidatedFriendLocation(
                entry.loc,
                entry.receivedAtMonoMs,
                calibration,
                entry.messageServerTime
              );
              if (
                validated &&
                validated.expiresAtMonoMs !== undefined &&
                nowSample.monoMs < validated.expiresAtMonoMs
              ) {
                next[entry.loc.user_id] = validated;
                mutated = true;
              }
            }
            if (mutated) base = next;
          }

          return base;
        });
      },
      onStatusChange: (nextStatus) => {
        setWsStatus(nextStatus);
        if (nextStatus === "closed_terminal") {
          terminalLockedRef.current = true;
          revokedRef.current = false;
          setTerminalLocked(true);
          setRevokedMessage(null);
          clearPendingLocations();
          setFriendsLocations({});
        } else if (nextStatus === "revoked") {
          revokedRef.current = true;
          clearPendingLocations();
          setFriendsLocations({});
        } else if (nextStatus === "offline" || nextStatus === "reconnecting") {
          needsCatchupReconcileRef.current = true;
          clearPendingLocations();
        }
      },
      onOpen: () => {
        if (hasOpenedWsOnceRef.current) {
          // Every reconnect must complete a post-subscribe catch-up even if a pre-handshake REST succeeded
          needsCatchupReconcileRef.current = true;
        } else {
          hasOpenedWsOnceRef.current = true;
        }
        // Clear stale pins immediately on reconnect; server sends fresh snapshot only if non-empty
        clearPendingLocations();
        setFriendsLocations({});
      },
      onReconcile: (reason, gen) => reconcileBarathonState(reason, gen),
    });

    wsClientRef.current = client;
    client.start();

    return () => {
      client.dispose();
      if (wsClientRef.current === client) {
        wsClientRef.current = null;
      }
    };
  }, [
    session?.token,
    preview?.id,
    isTerminal,
    revokedMessage,
    buildValidatedFriendLocation,
    clearPendingLocations,
    getClockTracker,
    handleWsMessage,
    handleImmediateWsClose,
    reconcileBarathonState,
  ]);

  // Quiet REST fallback polling (~60s +/-15% jitter) ONLY while WS is healthy and barathon is active
  // (30 guests on 1 shared IP => ~30 req/min, safely under Traefik's 100 req/min cap).
  useEffect(() => {
    if (!session?.token || !preview?.id || isTerminal || isRevoked) return;
    if (wsStatus !== "connected") return;

    const jitteredIntervalMs = Math.round(
      QUIET_POLL_BASE_MS * (0.85 + Math.random() * 0.3)
    );
    const timer = setInterval(() => {
      void reconcileBarathonState(
        "poll",
        wsClientRef.current?.getConnectionGeneration()
      );
    }, jitteredIntervalMs);

    return () => clearInterval(timer);
  }, [
    session?.token,
    preview?.id,
    isTerminal,
    isRevoked,
    wsStatus,
    reconcileBarathonState,
  ]);

  // Defensive monotonic freshness ticker, resume prune, AND exact-deadline pruning
  // (guarantees conservative 60s TTL expiry right on schedule regardless of clock steps or OS sleep).
  const friendCount = Object.keys(friendsLocations).length;
  useEffect(() => {
    if (typeof document === "undefined" && typeof window === "undefined") {
      return;
    }
    const handleResumePrune = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      const sample = getClockTracker().sample();
      if (!sample.reliable || !Number.isFinite(sample.monoMs)) {
        clearPendingLocations();
        setFriendsLocations({});
        return;
      }
      if (sample.clockDiscontinuity) {
        clearPendingLocations();
        wsClientRef.current?.recalibrateOnClockChange();
      }
      setMonoNowMs(sample.monoMs);
      setWallNowMs(sample.wallMs);
      setFriendsLocations((prev) =>
        pruneStaleFriendLocations(prev, sample.monoMs)
      );
    };
    document?.addEventListener("visibilitychange", handleResumePrune);
    window?.addEventListener("pageshow", handleResumePrune);
    return () => {
      document?.removeEventListener("visibilitychange", handleResumePrune);
      window?.removeEventListener("pageshow", handleResumePrune);
    };
  }, [clearPendingLocations, getClockTracker]);

  useEffect(() => {
    if (friendCount === 0) return;

    const ticker = setInterval(() => {
      const sample = getClockTracker().sample();
      if (!sample.reliable || !Number.isFinite(sample.monoMs)) {
        clearPendingLocations();
        setFriendsLocations({});
        return;
      }
      if (sample.clockDiscontinuity) {
        clearPendingLocations();
        wsClientRef.current?.recalibrateOnClockChange();
      }
      setMonoNowMs(sample.monoMs);
      setWallNowMs(sample.wallMs);
      setFriendsLocations((prev) =>
        pruneStaleFriendLocations(prev, sample.monoMs)
      );
    }, FRESHNESS_TICK_INTERVAL_MS);

    return () => clearInterval(ticker);
  }, [friendCount, clearPendingLocations, getClockTracker]);

  useEffect(() => {
    if (friendCount === 0) return;
    const sample = getClockTracker().sample();
    if (!sample.reliable || !Number.isFinite(sample.monoMs)) {
      clearPendingLocations();
      setFriendsLocations({});
      return;
    }
    if (sample.clockDiscontinuity) {
      clearPendingLocations();
      wsClientRef.current?.recalibrateOnClockChange();
    }
    const nextDelayMs = getNextFriendExpiryDelayMs(
      friendsLocations,
      sample.monoMs
    );
    if (nextDelayMs === null) return;

    const expiryTimer = setTimeout(() => {
      const nowSample = getClockTracker().sample();
      if (!nowSample.reliable || !Number.isFinite(nowSample.monoMs)) {
        clearPendingLocations();
        setFriendsLocations({});
        return;
      }
      if (nowSample.clockDiscontinuity) {
        clearPendingLocations();
        wsClientRef.current?.recalibrateOnClockChange();
      }
      setMonoNowMs(nowSample.monoMs);
      setWallNowMs(nowSample.wallMs);
      setFriendsLocations((prev) =>
        pruneStaleFriendLocations(prev, nowSample.monoMs)
      );
    }, nextDelayMs + 10);

    return () => clearTimeout(expiryTimer);
  }, [friendsLocations, friendCount, clearPendingLocations, getClockTracker]);

  // Handle guest join submission
  async function handleJoinSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanUsername = usernameInput.trim();
    if (cleanUsername.length < 2) {
      setJoinError("Merci d'indiquer un prénom ou pseudo (au moins 2 caractères).");
      return;
    }

    const codeAtStart = codeRef.current;
    joinAbortRef.current?.abort();
    const controller = new AbortController();
    joinAbortRef.current = controller;

    try {
      setJoining(true);
      setJoinError(null);

      const res = await fetchJsonWithTimeout<{
        detail?: string;
        access_token?: string;
        user?: { id: number; username: string };
        barathon?: { id: number; name: string; status?: string; stops?: BarathonStop[] };
      }>(
        `${API_BASE_URL}/barathons/join-guest`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            join_code: codeAtStart,
            username: cleanUsername,
          }),
        },
        controller,
        REST_TIMEOUT_MS,
        { parseSuccessBody: true, parseErrorBody: true }
      );

      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        codeRef.current !== codeAtStart
      ) {
        return;
      }

      if (!res.ok) {
        const errDetail = res.data?.detail;
        const errCode = res.headers?.get?.("X-Error-Code");
        if (res.status === 409 || errCode === "GUEST_USERNAME_TAKEN") {
          throw new Error(
            "Ce pseudo est déjà utilisé dans ce barathon. Choisis-en un autre ou ajoute ton initiale."
          );
        }
        if (res.status === 404) {
          throw new Error("Code d'invitation invalide ou introuvable.");
        }
        if (res.status === 400) {
          throw new Error(
            errDetail || "Impossible de rejoindre ce barathon."
          );
        }
        throw new Error(
          errDetail || "Impossible de rejoindre ce barathon pour le moment."
        );
      }

      const joinData = res.data;
      if (
        !joinData?.access_token ||
        !joinData?.user ||
        !joinData?.barathon
      ) {
        throw new Error("Réponse invalide du serveur.");
      }

      // Abort any older public preview request now that we are authenticated
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
      sessionEpochRef.current += 1;
      stateVersionRef.current += 1;
      needsCatchupReconcileRef.current = false;
      roleFetchedRef.current = false;

      const newSession = sanitizeGuestSessionForStorage({
        token: joinData.access_token,
        user_id: joinData.user.id,
        username: joinData.user.username,
        barathon_id: joinData.barathon.id,
        barathon_name: joinData.barathon.name,
        assigned_role: null,
      });

      try {
        localStorage.setItem(
          getGuestStorageKey(codeAtStart),
          JSON.stringify(newSession)
        );
      } catch {
        // Ignore storage write errors (e.g. private browsing quota)
      }

      const initialStops = sortStops(
        Array.isArray(joinData.barathon?.stops) ? joinData.barathon.stops : []
      );
      stopsRef.current = initialStops;
      sessionRef.current = newSession;
      sessionKeyRef.current = makeSessionKey(newSession);
      revokedRef.current = false;
      terminalLockedRef.current = false;
      setStops(initialStops);
      setRevokedMessage(null);
      setTerminalLocked(false);
      setSession(newSession);
      setLastSyncAt(Date.now());
      if (joinData.barathon?.status) {
        setPreview((prev) =>
          prev
            ? {
                ...prev,
                status: joinData.barathon!.status!,
                stops_count: initialStops.length || prev.stops_count,
                participants_count: prev.participants_count + 1,
              }
            : prev
        );
      }
      showToast(`Bienvenue dans le barathon, ${newSession.username} ! 🍻`);
    } catch (err: unknown) {
      if (isAbortError(err) && !mountedRef.current) {
        return;
      }
      if (mountedRef.current && codeRef.current === codeAtStart) {
        setJoinError(
          isAbortError(err)
            ? "Le serveur met trop de temps à répondre. Vérifie ta connexion et réessaie."
            : err instanceof Error
            ? err.message
            : "Erreur de connexion. Vérifie ton réseau et réessaie."
        );
      }
    } finally {
      if (joinAbortRef.current === controller) {
        joinAbortRef.current = null;
      }
      if (mountedRef.current) {
        setJoining(false);
      }
    }
  }

  function handleResetRevokedSession() {
    abortAllSessionRequests();
    clearStoredSession(code);
    sessionEpochRef.current += 1;
    stateVersionRef.current += 1;
    needsCatchupReconcileRef.current = false;
    hasOpenedWsOnceRef.current = false;
    roleFetchedRef.current = false;
    terminalLockedRef.current = false;
    revokedRef.current = false;
    setTerminalLocked(false);
    setRevokedMessage(null);
    sessionRef.current = null;
    sessionKeyRef.current = null;
    setSession(null);
    clearPendingLocations();
    setFriendsLocations({});
    setWsStatus("idle");
    void loadPreview(false);
  }

  const orderedStops = useMemo(() => sortStops(stops), [stops]);
  const currentStop = useMemo(
    () => findCurrentStop(orderedStops),
    [orderedStops]
  );
  const currentStopIndex = useMemo(() => {
    if (!currentStop) return 0;
    const idx = orderedStops.findIndex((s) => s.id === currentStop.id);
    return idx >= 0 ? idx : 0;
  }, [currentStop, orderedStops]);
  const completedCount = useMemo(
    () => orderedStops.filter((s) => s.is_completed).length,
    [orderedStops]
  );
  const friendsList = useMemo(
    () => Object.values(friendsLocations),
    [friendsLocations]
  );

  // Loading state
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4">
        <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center animate-bounce mb-4">
          <Beer className="w-8 h-8 text-amber-400" aria-hidden="true" />
        </div>
        <p className="text-slate-400 text-sm font-medium animate-pulse">
          Chargement du barathon…
        </p>
      </div>
    );
  }

  // Error / Not found state
  if (fetchError || !preview) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-6 text-center">
        <div className="w-16 h-16 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center mb-4">
          <AlertCircle className="w-8 h-8 text-red-400" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-bold text-white text-balance mb-2">
          Barathon introuvable
        </h1>
        <p className="text-slate-400 text-sm text-pretty max-w-xs mb-6">
          {fetchError || "Le code d'invitation n'est pas valide ou a expiré."}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/join"
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-bold inline-flex items-center transition"
          >
            Saisir un autre code
          </Link>
          <Link
            href="/"
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium inline-flex items-center transition"
          >
            Accueil
          </Link>
        </div>
      </div>
    );
  }

  const connectionBadge = (() => {
    if (isTerminal) {
      return {
        label: "Terminé",
        className: "bg-slate-800 text-slate-300 border border-slate-700",
        pulse: false,
      };
    }
    if (isRevoked) {
      return {
        label: "Session close",
        className: "bg-red-500/10 text-red-300 border border-red-500/30",
        pulse: false,
      };
    }
    if (wsConnected) {
      return {
        label: "En direct",
        className:
          "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
        pulse: true,
      };
    }
    if (wsStatus === "offline") {
      return {
        label: "Hors ligne",
        className: "bg-amber-500/10 text-amber-300 border border-amber-500/30",
        pulse: false,
      };
    }
    return {
      label: "Reconnexion…",
      className: "bg-amber-500/10 text-amber-300 border border-amber-500/20",
      pulse: false,
    };
  })();

  const gpsStatusLabel = (() => {
    switch (gps.status) {
      case "active":
        return gps.localPosition?.accuracy
          ? `Position partagée en direct (±${gps.localPosition.accuracy} m)`
          : "Position partagée en direct";
      case "prompt":
        return "Demande d'autorisation GPS en cours…";
      case "denied":
        return "GPS refusé — parcours et itinéraires 100 % accessibles";
      case "unavailable":
        return "Géolocalisation indisponible sur cet appareil";
      case "paused_background":
        if (preview.status !== "started") {
          return "Partage prêt — démarrera dès le lancement du barathon";
        }
        if (!wsConnected) {
          return "Partage en pause (connexion temps réel indisponible)";
        }
        return "Partage en pause (arrière-plan ou hors ligne)";
      case "error":
        return "Signal GPS faible (intérieur / sous-sol)";
      case "stopped_terminal":
        return "Partage GPS arrêté";
      default:
        return "Partage GPS désactivé (facultatif)";
    }
  })();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center selection:bg-amber-500 selection:text-slate-950 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))]">
      {/* Toast Notification Banner */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-4 z-50 px-4 w-full max-w-md"
        >
          <div className="bg-gradient-to-r from-amber-600 to-amber-500 text-slate-950 font-semibold px-4 py-3 rounded-2xl shadow-xl shadow-amber-500/20 flex items-center gap-3">
            <Sparkles className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span className="text-sm flex-1">{toastMessage}</span>
          </div>
        </div>
      )}

      {/* Main Top Header */}
      <header className="w-full max-w-md px-5 py-3.5 flex items-center justify-between border-b border-slate-900/60">
        <Link href="/" className="flex items-center gap-2 group min-h-[44px]">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-600 to-amber-400 flex items-center justify-center shadow-lg shadow-amber-500/20 group-hover:scale-105 transition-transform">
            <Beer className="w-4 h-4 text-slate-950" aria-hidden="true" />
          </div>
          <span className="text-lg font-bold tracking-tight text-white">
            Pub<span className="text-amber-400">Rush</span>
          </span>
        </Link>

        <div className="flex items-center gap-2">
          {session && (
            <span
              role="status"
              aria-live="polite"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${connectionBadge.className}`}
            >
              <Radio
                className={`w-3 h-3 ${
                  connectionBadge.pulse ? "animate-pulse text-emerald-400" : ""
                }`}
                aria-hidden="true"
              />
              {connectionBadge.label}
            </span>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <main className="w-full max-w-md px-4 py-5 flex-1 flex flex-col">
        {!session ? (
          /* ==================================================================== */
          /* STATE A: PRE-JOIN INVITATION                                         */
          /* ==================================================================== */
          <div className="flex flex-col gap-5">
            {/* Header invitation card */}
            <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-slate-900 via-slate-900/90 to-slate-950 border border-slate-800/80 p-6 shadow-2xl">
              <div className="absolute top-0 right-0 w-36 h-36 bg-amber-500/10 rounded-full blur-2xl pointer-events-none" />

              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-semibold">
                  <PartyPopper className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Invitation à rejoindre</span>
                </div>
                <span
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full border ${
                    preview.status === "started"
                      ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                      : isTerminal
                      ? "bg-slate-800 text-slate-300 border-slate-700"
                      : "bg-blue-500/10 text-blue-300 border-blue-500/20"
                  }`}
                >
                  {preview.status === "started"
                    ? "En cours"
                    : isTerminal
                    ? "Terminé"
                    : "Planifié"}
                </span>
              </div>

              <h1 className="text-2xl font-black text-white tracking-tight text-balance mb-2">
                {preview.name}
              </h1>

              <p className="text-sm text-slate-400 mb-5">
                Organisé par{" "}
                <span className="text-amber-400 font-semibold">
                  {preview.creator_username}
                </span>
              </p>

              {/* Quick stats pills */}
              <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-800/80">
                <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/50">
                  <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-400">
                    <Beer className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="text-base font-bold text-white">
                      {preview.stops_count}
                    </div>
                    <div className="text-xs text-slate-400">Bars prévus</div>
                  </div>
                </div>

                <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/50">
                  <div className="w-8 h-8 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-400">
                    <Users className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="text-base font-bold text-white">
                      {preview.participants_count}
                    </div>
                    <div className="text-xs text-slate-400">Amis présents</div>
                  </div>
                </div>
              </div>
            </div>

            {isTerminal ? (
              <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 text-center">
                <Flag
                  className="w-8 h-8 text-amber-400 mx-auto mb-3"
                  aria-hidden="true"
                />
                <h2 className="text-base font-bold text-white mb-1">
                  Ce barathon est terminé
                </h2>
                <p className="text-xs text-slate-400 text-pretty mb-4">
                  Les inscriptions invitées sont closes pour cette soirée.
                </p>
                <Link
                  href="/join"
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center transition"
                >
                  Rejoindre un autre barathon
                </Link>
              </div>
            ) : (
              /* Quick Guest Join Form */
              <div className="rounded-3xl bg-slate-900/70 border border-slate-800/80 p-6 shadow-xl backdrop-blur-md">
                <h2 className="text-base font-bold text-white mb-1">
                  Rejoins la fête en 1 seconde !
                </h2>
                <p className="text-xs text-slate-400 text-pretty mb-4">
                  Aucun compte ni application requis. Indique juste ton prénom ou pseudo pour jouer avec le groupe.
                </p>

                <form
                  onSubmit={handleJoinSubmit}
                  className="flex flex-col gap-3"
                  noValidate
                >
                  <div>
                    <label
                      htmlFor="username"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Ton prénom ou pseudo
                    </label>
                    <input
                      id="username"
                      name="username"
                      type="text"
                      required
                      minLength={2}
                      maxLength={30}
                      autoComplete="nickname"
                      placeholder="Ex : Sophie, Thomas, Alex…"
                      value={usernameInput}
                      onChange={(e) => {
                        setUsernameInput(e.target.value);
                        if (joinError) setJoinError(null);
                      }}
                      aria-invalid={joinError ? "true" : "false"}
                      aria-describedby={joinError ? "join-error" : undefined}
                      className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-slate-950 border border-slate-700/80 text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 text-base transition"
                    />
                  </div>

                  {joinError && (
                    <p
                      id="join-error"
                      role="alert"
                      className="text-xs text-red-400 font-medium"
                    >
                      {joinError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={joining || usernameInput.trim().length < 2}
                    className="w-full min-h-[48px] mt-1 py-3.5 px-4 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold text-sm shadow-lg shadow-amber-500/25 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {joining ? (
                      <span>Connexion…</span>
                    ) : (
                      <>
                        <span>Rejoindre la fête !</span>
                        <Beer className="w-4 h-4" aria-hidden="true" />
                      </>
                    )}
                  </button>
                </form>
              </div>
            )}

            {/* Deep link app button for users with the native app installed */}
            <div className="p-4 rounded-2xl bg-slate-900/40 border border-slate-800/40 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Smartphone
                  className="w-5 h-5 text-slate-400 shrink-0"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-300">
                    Tu as l&apos;application mobile ?
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Ouvrir directement dans PubRush
                  </div>
                </div>
              </div>

              <a
                href={`pubrush://join/${encodeURIComponent(code)}`}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 text-xs font-semibold inline-flex items-center shrink-0 transition"
              >
                Ouvrir l&apos;app
              </a>
            </div>
          </div>
        ) : (
          /* ==================================================================== */
          /* STATE B: ACTIVE LIVE COMPANION (POST-JOIN)                           */
          /* ==================================================================== */
          <div className="flex flex-col gap-4">
            {/* Identity & Barathon Header */}
            <div className="flex items-center justify-between gap-3 bg-slate-900/80 border border-slate-800/80 px-4 py-3 rounded-2xl">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-400 truncate">
                  {preview.name} · {preview.participants_count} participant
                  {preview.participants_count > 1 ? "s" : ""}
                </div>
                <div className="text-sm font-bold text-white flex items-center gap-1.5 mt-0.5">
                  <span className="truncate">{session.username}</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 font-semibold border border-amber-500/20 shrink-0">
                    Invité
                  </span>
                </div>
              </div>

              {session.assigned_role && (
                <div className="text-right shrink-0">
                  <div className="text-[10px] text-slate-400 uppercase font-semibold">
                    Ton rôle
                  </div>
                  <div className="text-xs font-bold text-amber-400">
                    🎭 {session.assigned_role}
                  </div>
                </div>
              )}
            </div>

            {/* Revocation / Session Invalid Banner */}
            {isRevoked && (
              <div
                role="alert"
                className="rounded-3xl bg-red-500/10 border border-red-500/30 p-5 flex flex-col gap-3"
              >
                <div className="flex items-start gap-3">
                  <ShieldAlert
                    className="w-5 h-5 text-red-400 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <h2 className="text-sm font-bold text-white mb-1">
                      Accès interrompu
                    </h2>
                    <p className="text-xs text-red-200/90 text-pretty">
                      {revokedMessage ||
                        "Ta session invité n'est plus valide pour ce barathon."}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleResetRevokedSession}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold cursor-pointer transition"
                  >
                    Rejoindre à nouveau
                  </button>
                  <Link
                    href="/"
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center transition"
                  >
                    Retour accueil
                  </Link>
                </div>
              </div>
            )}

            {/* Degraded Network / Reconnection Banner (NEVER shown on terminal or revoked state) */}
            {isDegradedNetwork && (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center justify-between gap-3 p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <WifiOff
                    className="w-4 h-4 text-amber-400 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="font-bold text-white mb-0.5">
                      {wsStatus === "offline"
                        ? "Connexion réseau perdue"
                        : "Reconnexion en cours…"}
                    </div>
                    <div className="text-pretty text-amber-200/90">
                      La liste des bars reste consultable. Synchronisation automatique dès le retour du réseau.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void wsClientRef.current?.triggerForegroundRecovery();
                    void reconcileBarathonState("manual");
                  }}
                  disabled={reconciling}
                  aria-label="Réessayer la synchronisation"
                  className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 font-semibold shrink-0 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${reconciling ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                  <span>Sync</span>
                </button>
              </div>
            )}

            {/* ================================================================== */}
            {/* TERMINAL VIEW: BARATHON COMPLETED / STOPPED                        */}
            {/* ================================================================== */}
            {isTerminal ? (
              <div className="flex flex-col gap-4">
                <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-slate-900 via-slate-900/95 to-slate-950 border border-emerald-500/30 p-6 text-center shadow-2xl">
                  <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mx-auto mb-3">
                    <Flag
                      className="w-7 h-7 text-emerald-400"
                      aria-hidden="true"
                    />
                  </div>
                  <h1 className="text-2xl font-black text-white text-balance mb-1">
                    Barathon terminé !
                  </h1>
                  <p className="text-sm text-slate-300 text-pretty mb-4">
                    Le partage GPS et la connexion temps réel ont été arrêtés automatiquement.
                  </p>
                  <div className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-slate-950/70 border border-slate-800 text-xs font-semibold text-amber-300">
                    <CheckCircle2
                      className="w-4 h-4 text-emerald-400"
                      aria-hidden="true"
                    />
                    <span>
                      {completedCount} / {orderedStops.length} étape
                      {orderedStops.length > 1 ? "s" : ""} validée
                      {completedCount > 1 ? "s" : ""}
                    </span>
                  </div>
                </div>

                {/* Final read-only route recap */}
                {orderedStops.length > 0 && (
                  <div className="rounded-3xl bg-slate-900/60 border border-slate-800/80 p-5">
                    <h2 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
                      <Beer
                        className="w-4 h-4 text-amber-400"
                        aria-hidden="true"
                      />
                      <span>Récapitulatif du parcours</span>
                    </h2>
                    <div className="flex flex-col gap-2.5">
                      {orderedStops.map((stop, idx) => (
                        <div
                          key={stop.id}
                          className="flex items-center gap-3 p-3 rounded-2xl bg-slate-950/60 border border-slate-800/60"
                        >
                          <div
                            className={`w-7 h-7 rounded-xl shrink-0 flex items-center justify-center text-xs font-bold ${
                              stop.is_completed
                                ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                                : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {stop.is_completed ? (
                              <CheckCircle2
                                className="w-4 h-4"
                                aria-hidden="true"
                              />
                            ) : (
                              idx + 1
                            )}
                          </div>
                          <span
                            className={`text-sm font-semibold truncate ${
                              stop.is_completed ? "text-slate-200" : "text-slate-400"
                            }`}
                          >
                            {stop.name}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <Link
                  href="/"
                  className="min-h-[48px] w-full py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-semibold flex items-center justify-center transition"
                >
                  Retourner à l&apos;accueil PubRush
                </Link>
              </div>
            ) : !isRevoked ? (
              /* ================================================================ */
              /* ACTIVE / PLANNED VIEW                                            */
              /* ================================================================ */
              <>
                {/* Hero Current Stop Card */}
                {currentStop ? (
                  <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-slate-900 via-slate-900/95 to-slate-950 border border-amber-500/30 p-5 shadow-2xl shadow-amber-500/5">
                    <div className="absolute top-0 right-0 w-36 h-36 bg-amber-500/15 rounded-full blur-3xl pointer-events-none" />

                    <div className="flex items-center justify-between gap-2 mb-2.5">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-400 text-xs font-bold border border-amber-500/20">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" />
                        Étape {currentStopIndex + 1} sur {orderedStops.length}
                      </span>

                      <span className="text-xs font-medium text-slate-300">
                        {preview.status === "started"
                          ? "En cours 🍻"
                          : "En attente du départ ⏳"}
                      </span>
                    </div>

                    <h1 className="text-2xl font-black text-white tracking-tight text-balance mb-1">
                      {currentStop.name}
                    </h1>

                    {currentStop.address && (
                      <p className="text-xs text-slate-400 flex items-center gap-1.5 mb-4">
                        <MapPin
                          className="w-3.5 h-3.5 text-amber-400 shrink-0"
                          aria-hidden="true"
                        />
                        <span>{currentStop.address}</span>
                      </p>
                    )}

                    <a
                      href={getExternalDirectionsUrl(currentStop)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full min-h-[48px] mt-3 py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm shadow-lg shadow-amber-500/25 transition flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Navigation className="w-4 h-4" aria-hidden="true" />
                      <span>Itinéraire piéton</span>
                      <ExternalLink
                        className="w-3.5 h-3.5 opacity-70"
                        aria-hidden="true"
                      />
                    </a>
                  </div>
                ) : (
                  <div className="p-6 rounded-3xl bg-slate-900/60 border border-slate-800 text-center">
                    <Beer
                      className="w-8 h-8 text-slate-500 mx-auto mb-2"
                      aria-hidden="true"
                    />
                    <p className="text-sm text-slate-300 font-semibold">
                      {orderedStops.length > 0 &&
                      completedCount === orderedStops.length
                        ? "Toutes les étapes du parcours sont validées ! 🎉"
                        : "En attente des étapes du barathon…"}
                    </p>
                  </div>
                )}

                {/* Opt-in GPS Sharing Card (strictly optional, never auto-enabled) */}
                <div className="rounded-2xl bg-slate-900/75 border border-slate-800/80 p-4 flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                          gps.status === "active"
                            ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                            : "bg-slate-800 text-slate-400 border border-slate-700"
                        }`}
                      >
                        {gps.optIn ? (
                          <LocateFixed className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <LocateOff className="w-4 h-4" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white">
                          Partage de position en direct
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {gpsStatusLabel}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={gps.toggleGps}
                      aria-pressed={gps.optIn}
                      className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold shrink-0 transition cursor-pointer ${
                        gps.optIn
                          ? "bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40"
                          : "bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700"
                      }`}
                    >
                      {gps.optIn ? "Désactiver" : "Activer GPS"}
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-400 text-pretty leading-relaxed">
                    Facultatif : ta position est partagée uniquement avec ce groupe quand cette page est ouverte et n&apos;est jamais enregistrée.
                  </p>

                  {gps.errorMessage && (
                    <p
                      role="status"
                      className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2"
                    >
                      {gps.errorMessage}
                    </p>
                  )}
                </div>

                {/* Accessible View Switcher: Parcours (List) vs Carte (Leaflet) */}
                <div
                  role="tablist"
                  aria-label="Mode d'affichage du barathon"
                  className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-900/90 border border-slate-800/80"
                >
                  <button
                    type="button"
                    role="tab"
                    id="tab-route"
                    aria-selected={activeView === "route"}
                    aria-controls="panel-route"
                    onClick={() => setActiveView("route")}
                    className={`min-h-[44px] rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer ${
                      activeView === "route"
                        ? "bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20"
                        : "text-slate-300 hover:bg-slate-800/70"
                    }`}
                  >
                    <List className="w-4 h-4" aria-hidden="true" />
                    <span>
                      Parcours ({completedCount}/{orderedStops.length})
                    </span>
                  </button>

                  <button
                    type="button"
                    role="tab"
                    id="tab-map"
                    aria-selected={activeView === "map"}
                    aria-controls="panel-map"
                    onClick={() => setActiveView("map")}
                    className={`min-h-[44px] rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer ${
                      activeView === "map"
                        ? "bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20"
                        : "text-slate-300 hover:bg-slate-800/70"
                    }`}
                  >
                    <MapIcon className="w-4 h-4" aria-hidden="true" />
                    <span>
                      Carte
                      {friendsList.length > 0 ? ` (${friendsList.length})` : ""}
                    </span>
                  </button>
                </div>

                {/* Panel: Interactive Leaflet Map with instant fallback to List */}
                {activeView === "map" && (
                  <div id="panel-map" role="tabpanel" aria-labelledby="tab-map">
                    <GuestBarathonMap
                      stops={orderedStops}
                      currentStopId={currentStop?.id ?? null}
                      friendsLocations={friendsLocations}
                      localPosition={gps.localPosition}
                      onFallbackToList={() => setActiveView("route")}
                      nowMs={wallNowMs}
                      monoNowMs={monoNowMs}
                    />
                  </div>
                )}

                {/* Panel: Timeline Route Progression (always usable without map or GPS) */}
                {activeView === "route" && (
                  <div
                    id="panel-route"
                    role="tabpanel"
                    aria-labelledby="tab-route"
                    className="rounded-3xl bg-slate-900/60 border border-slate-800/80 p-5"
                  >
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-sm font-bold text-white flex items-center gap-2">
                        <Beer
                          className="w-4 h-4 text-amber-400"
                          aria-hidden="true"
                        />
                        <span>Parcours du barathon</span>
                      </h2>
                      <span className="text-xs text-slate-400">
                        {completedCount} / {orderedStops.length} validés
                      </span>
                    </div>

                    <div className="flex flex-col gap-3">
                      {orderedStops.map((stop, idx) => {
                        const isCurrent = currentStop?.id === stop.id;
                        const isDone = stop.is_completed;

                        return (
                          <div
                            key={stop.id}
                            className={`flex items-center gap-3 p-3 rounded-2xl transition border ${
                              isCurrent
                                ? "bg-amber-500/10 border-amber-500/40"
                                : isDone
                                ? "bg-slate-950/40 border-slate-800/40 opacity-75"
                                : "bg-slate-950/60 border-slate-800/60"
                            }`}
                          >
                            {/* Step Indicator */}
                            <div
                              className={`w-8 h-8 rounded-xl shrink-0 flex items-center justify-center text-xs font-bold ${
                                isDone
                                  ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                                  : isCurrent
                                  ? "bg-amber-500 text-slate-950 shadow-md shadow-amber-500/30"
                                  : "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {isDone ? (
                                <CheckCircle2
                                  className="w-4 h-4"
                                  aria-hidden="true"
                                />
                              ) : (
                                idx + 1
                              )}
                            </div>

                            {/* Info */}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`text-sm font-semibold truncate ${
                                    isCurrent
                                      ? "text-amber-300 font-bold"
                                      : isDone
                                      ? "text-slate-400 line-through"
                                      : "text-slate-200"
                                  }`}
                                >
                                  {stop.name}
                                </span>
                                {isCurrent && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500 text-slate-950 shrink-0">
                                    Actuel
                                  </span>
                                )}
                              </div>

                              {stop.address && (
                                <div className="text-xs text-slate-500 truncate mt-0.5">
                                  {stop.address}
                                </div>
                              )}
                            </div>

                            {/* Link to external walking directions */}
                            <a
                              href={getExternalDirectionsUrl(stop)}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Itinéraire vers ${stop.name}`}
                              className="min-h-[44px] min-w-[44px] rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 inline-flex items-center justify-center transition shrink-0"
                            >
                              <MapPin className="w-4 h-4" aria-hidden="true" />
                            </a>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Friends Live Location Widget */}
                <div className="rounded-3xl bg-slate-900/60 border border-slate-800/80 p-5">
                  <div className="flex items-center justify-between mb-3">
                    <h2 className="text-sm font-bold text-white flex items-center gap-2">
                      <Users
                        className="w-4 h-4 text-amber-400"
                        aria-hidden="true"
                      />
                      <span>Amis localisés ({friendsList.length})</span>
                    </h2>
                    {wsConnected && friendsList.length > 0 && (
                      <span className="text-[10px] text-emerald-400 font-semibold flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        En direct
                      </span>
                    )}
                  </div>

                  {friendsList.length === 0 ? (
                    <p className="text-xs text-slate-400 text-pretty">
                      {preview.status !== "started"
                        ? "Les positions des participants apparaîtront dès le démarrage du barathon."
                        : "Aucun autre participant ne partage sa position en ce moment."}
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {friendsList.map((friend) => (
                        <div
                          key={friend.user_id}
                          className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/60 border border-slate-800/60"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={`w-8 h-8 rounded-lg border flex items-center justify-center font-bold text-xs shrink-0 ${
                                friend.is_guest
                                  ? "bg-sky-500/15 text-sky-300 border-sky-500/30"
                                  : "bg-amber-500/20 text-amber-400 border-amber-500/30"
                              }`}
                            >
                              {friend.username.slice(0, 2).toUpperCase()}
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-white flex items-center gap-1.5">
                                <span className="truncate">{friend.username}</span>
                                <span
                                  className={`text-[9px] px-1.5 py-0.5 rounded border shrink-0 ${
                                    friend.is_guest
                                      ? "bg-sky-500/10 text-sky-300 border-sky-500/20"
                                      : "bg-orange-500/10 text-orange-300 border-orange-500/20"
                                  }`}
                                >
                                  {friend.is_guest ? "Web" : "Mobile"}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {formatRelativeFreshness(
                                  friend.recordedAtMonoMs ?? friend.receivedAt,
                                  friend.recordedAtMonoMs !== undefined
                                    ? monoNowMs
                                    : wallNowMs
                                )}
                              </div>
                            </div>
                          </div>

                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${friend.latitude},${friend.longitude}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Voir la position de ${friend.username} sur Google Maps`}
                            className="min-h-[44px] px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-400 text-xs font-semibold inline-flex items-center gap-1 shrink-0 transition"
                          >
                            <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Voir</span>
                          </a>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Bottom sync status footer */}
                <div className="text-center py-2">
                  <p className="text-[11px] text-slate-500">
                    PubRush Web · Synchronisation temps réel active
                    {lastSyncAt
                      ? ` · Maj ${formatRelativeFreshness(lastSyncAt, wallNowMs)}`
                      : ""}
                  </p>
                </div>
              </>
            ) : null}
          </div>
        )}
      </main>
    </div>
  );
}
