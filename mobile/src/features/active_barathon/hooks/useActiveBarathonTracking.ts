import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';

import type { ActiveBarathonData, LatLng, TrackingPhase } from '../types/activeBarathon.types';
import { getDistanceMeters } from '../utils/activeBarathon.distance';
import { remainingStopSeconds, type StopTimerSample } from '../utils/activeBarathon.timer';
import {
  cancelStopNotifications,
  ensureNotificationPermissions,
  scheduleFiveMinutesLeftNotification,
  scheduleOvertimeNotification,
} from '../services/activeBarathonNotifications.service';
import { openWalkingDirectionsInGoogleMaps } from '../services/activeBarathonNavigation.service';

type Params = {
  barathon: ActiveBarathonData | null;
  timer: StopTimerSample | null;
  remainingSeconds: number | null;
  canAutoStart: boolean;
  roomConnected: boolean;
  onAutoStart: () => void;
};

export function useActiveBarathonTracking({
  barathon, timer, remainingSeconds, canAutoStart, roomConnected, onAutoStart,
}: Params) {
  const [location, setLocation] = useState<{ currentLocation: LatLng | null; visitedPath: LatLng[] }>({
    currentLocation: null,
    visitedPath: [],
  });
  const locationSubscriptionRef = useRef<Location.LocationSubscription | null>(null);
  const notificationsCleanupRef = useRef<(() => void) | null>(null);
  const trackingStopped = useRef(false);
  const autoStartKey = useRef<string | null>(null);

  const activeStopIndex = barathon?.stops.findIndex((stop) => !stop.is_completed) ?? -1;
  const activeStop = barathon?.stops[activeStopIndex] ?? null;
  const activeStopLocation = activeStop && { latitude: activeStop.latitude, longitude: activeStop.longitude };
  const distanceToActiveStopMeters = location.currentLocation && activeStopLocation
    ? Math.round(getDistanceMeters(location.currentLocation, activeStopLocation))
    : null;
  const timerAtStop = timer?.snapshot.stop_id === activeStop?.id ? timer : null;
  const snapshot = timerAtStop?.snapshot;
  let phase: TrackingPhase = 'en_route';
  if (!activeStop && barathon?.stops.length) phase = 'finished';
  else if (snapshot?.paused_at_ms != null) phase = 'paused';
  else if (snapshot?.deadline_at_ms != null) phase = remainingSeconds === 0 ? 'overtime' : 'in_stop';

  useEffect(() => {
    let disposed = false;
    trackingStopped.current = false;
    void ensureNotificationPermissions().catch(() => {});

    async function startLocationTracking() {
      const permission = await Location.requestForegroundPermissionsAsync();

      if (!permission.granted || disposed || trackingStopped.current) {
        return;
      }

      const lastKnown = await Location.getLastKnownPositionAsync({
        maxAge: 60000,
      });
      if (lastKnown && !disposed && !trackingStopped.current) {
        const initialPosition = {
          latitude: lastKnown.coords.latitude,
          longitude: lastKnown.coords.longitude,
        };

        setLocation((prev) => ({
          ...prev,
          currentLocation: initialPosition,
          visitedPath:
            prev.visitedPath.length === 0 ? [initialPosition] : prev.visitedPath,
        }));
      }

      if (disposed || trackingStopped.current) return;
      const subscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          timeInterval: 2500,
          distanceInterval: 4,
        },
        (location) => {
          if (disposed || trackingStopped.current) return;
          const newPosition = {
            latitude: location.coords.latitude,
            longitude: location.coords.longitude,
          };

          setLocation((prev) => {
            const lastPos = prev.visitedPath[prev.visitedPath.length - 1];
            let shouldAdd = true;
            if (lastPos) {
              const dist = getDistanceMeters(lastPos, newPosition);
              if (dist < 15) {
                shouldAdd = false;
              }
            }
            const updatedVisited = shouldAdd
              ? (prev.visitedPath.length >= 400
                  ? [...prev.visitedPath.slice(-350), newPosition]
                  : [...prev.visitedPath, newPosition])
              : prev.visitedPath;

            return {
              ...prev,
              currentLocation: newPosition,
              visitedPath: updatedVisited,
            };
          });
        }
      );
      if (disposed || trackingStopped.current) subscription.remove();
      else locationSubscriptionRef.current = subscription;
    }

    void startLocationTracking().catch(() => {});
    const appStateSub = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState !== 'active' || trackingStopped.current) return;
      void Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).then(({ coords }) => {
        if (disposed || trackingStopped.current) return;
        setLocation((prev) => ({
          ...prev, currentLocation: { latitude: coords.latitude, longitude: coords.longitude },
        }));
      }).catch(() => {});
    });

    return () => {
      disposed = true;
      appStateSub.remove();
      stopTracking();
    };
  }, []);

  useEffect(() => {
    if (!canAutoStart) {
      autoStartKey.current = null;
      return;
    }
    if (!snapshot || snapshot.deadline_at_ms !== null || distanceToActiveStopMeters === null ||
        distanceToActiveStopMeters > 50 || trackingStopped.current) return;
    const key = `${barathon?.id}:${snapshot.stop_id}:${snapshot.version}:${roomConnected}`;
    if (autoStartKey.current === key) return;
    autoStartKey.current = key;
    onAutoStart();
  }, [barathon?.id, snapshot, distanceToActiveStopMeters, canAutoStart, roomConnected, onAutoStart]);

  const timerForNotifications = useRef(timerAtStop);
  timerForNotifications.current = timerAtStop;
  useEffect(() => {
    const sample = timerForNotifications.current;
    const stopName = activeStop?.name;
    if (!sample || !stopName || sample.snapshot.deadline_at_ms === null ||
        sample.snapshot.paused_at_ms !== null || trackingStopped.current) return;
    const seconds = remainingStopSeconds(sample, performance.now());
    if (seconds <= 0) return;

    let cancelled = false;
    const ids = { fiveMin: null as string | null, overtime: null as string | null };
    function cancel() {
      cancelled = true;
      void cancelStopNotifications(ids).catch(() => {});
    }
    notificationsCleanupRef.current = cancel;
    void (async () => {
      try {
        ids.overtime = await scheduleOvertimeNotification(stopName, seconds);
        if (!cancelled && seconds > 300) {
          ids.fiveMin = await scheduleFiveMinutesLeftNotification(stopName, seconds - 300);
        }
      } catch {
        // Notification permissions and failures do not affect the timer.
      } finally {
        if (cancelled) void cancelStopNotifications(ids).catch(() => {});
      }
    })();
    return cancel;
  }, [barathon?.id, snapshot?.stop_id, snapshot?.deadline_at_ms, snapshot?.paused_at_ms, activeStop?.name]);

  function stopTracking() {
    trackingStopped.current = true;
    notificationsCleanupRef.current?.();
    locationSubscriptionRef.current?.remove();
    locationSubscriptionRef.current = null;
  }

  return {
    state: {
      ...location,
      activeStopIndex: activeStopIndex < 0 ? Math.max(0, (barathon?.stops.length ?? 0) - 1) : activeStopIndex,
      phase,
      remainingSeconds,
    },
    activeStop,
    distanceToActiveStopMeters,
    estimatedWalkMinutes: distanceToActiveStopMeters === null ? null : Math.max(1, Math.round(distanceToActiveStopMeters / 80)),
    openInGoogleMaps: () => openWalkingDirectionsInGoogleMaps(location.currentLocation, activeStopLocation),
    stopTracking,
  };
}
