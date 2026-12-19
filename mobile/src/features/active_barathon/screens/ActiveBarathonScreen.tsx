import type { NavigationProp, ParamListBase } from '@react-navigation/native';
import { navigationControlStyles } from '../../../lib/navigation.styles';
import RoutingAttribution from '../../create_barathon/components/RoutingAttribution';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, TextInput, View, TouchableOpacity, Text, Modal, ScrollView, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { getMapControlsLayout } from '../../create_barathon/services/mapLayout.service';
import { useLocalSearchParams, router, useNavigation } from 'expo-router';
import { Region } from 'react-native-maps';

import { getBarathonById, getMyActiveBarathon, stopBarathon, markBarathonFinished, advanceBarathonNextStep, updateStopTimer } from '../services/activeBarathon.service';
import { ActiveBarathonData } from '../types/activeBarathon.types';
import { ParticipantLocation } from '../types/webSocker.types';
import { useActiveBarathonTracking } from '../hooks/useActiveBarathonTracking';
import {
  anchorStopTimer,
  clockIsContinuous,
  remainingStopSeconds,
  sampleStopTimerClock,
  type StopTimerAction,
  type StopTimerSample,
} from '../utils/activeBarathon.timer';
import { styles } from '../styles/activeBarathon.styles';
import ActiveBarathonHeader from '../components/ActiveBarathonHeader';
import ActiveBarathonMap from '../components/ActiveBarathonMap';
import ActiveBarathonBottomPanel from '../components/ActiveBarathonBottomPanel';
import BarathonRolesModal from '../components/BarathonRolesModal';
import ActiveParticipantsModal from '../components/ActiveParticipantsModal';
import ReplaceOrAddStopModal from '../components/ReplaceOrAddStopModal';
import InviteFriendsModal from '../components/InviteFriendsModal';
import PhotoMysteryModal from '../components/PhotoMysteryModal';
import { PhotoMysterySnapshot } from '../types/photoMystery.types';
import { fetchPhotoMysteryState } from '../services/photoMysteryService';
import { reconcilePhotoMysteryState } from '../utils/photoMysteryState';
import { fetchMyRoleInBarathon, fetchBarathon, fetchBarathonRoles, AssignedBarathonRole, API_BASE_URL } from '../../../lib/api';
import { replaceRootRoute } from '../../../lib/navigation';
import { getAccessToken, getCurrentUserId } from '../../../lib/authStorage';
import { connectBarathonSocket, disconnectBarathonSocket, sendBarathonLocation, subscribeUserSocket, WSMessage } from '../services/webSocket.service';
import {
  saveCachedBarathon,
  getCachedBarathon,
  clearCachedBarathon,
  queueOfflineAction,
  flushOfflineActionsQueue,
  getOfflineActionsQueue,
} from '../services/offlineSync.service';

export default function ActiveBarathonScreen() {
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  useEffect(() => {
    const state = navigation.getState();
    if (!state || state.index === 0) return;
    const current = state.routes[state.index];
    if (current.name === 'active-barathon') {
      replaceRootRoute(router, { name: 'active-barathon', params: current.params });
    }
  }, [navigation]);
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const [headerHeight, setHeaderHeight] = useState(0);
  const [bottomHeight, setBottomHeight] = useState(0);
  const availableHeight = screenHeight - insets.top - insets.bottom - 24;
  const controlsLayout = getMapControlsLayout(screenHeight - insets.bottom - 12 - bottomHeight,
    insets.top + 12 + headerHeight);
  const params = useLocalSearchParams<{ barathonId?: string }>();
  const [barathon, setBarathon] = useState<ActiveBarathonData | null>(null);
  const [timerSample, setTimerSample] = useState<{ barathonId: number; value: StopTimerSample } | null>(null);
  const [timerSeconds, setTimerSeconds] = useState<number | null>(null);
  const [timerPending, setTimerPending] = useState(false);
  const [timerSuspended, setTimerSuspended] = useState(false);
  const [durationEditor, setDurationEditor] = useState<{ stopId: number; version: number; minutes: string } | null>(null);
  const timerCommandPending = useRef(false);
  const routeAdvancePending = useRef(false);
  const reconciliationSequence = useRef(0);
  const reconciliationAbort = useRef<AbortController | null>(null);
  const sessionEnded = useRef(false);
  const stopTrackingRef = useRef<() => void>(() => {});
  const currentBarathonId = useRef(barathon?.id);
  currentBarathonId.current = barathon?.id;
  const [loading, setLoading] = useState(true);
  const [endingMode, setEndingMode] = useState<'stop' | 'finish'>('stop');
  const endingInFlight = useRef(false);
  const [stopModalVisible, setStopModalVisible] = useState(false);
  const [modifyModalVisible, setModifyModalVisible] = useState(false);
  const [modifyMode, setModifyMode] = useState<'replace' | 'add'>('replace');
  const [stopping, setStopping] = useState(false);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [roles, setRoles] = useState<AssignedBarathonRole[]>([]);
  const [rolesModalVisible, setRolesModalVisible] = useState(false);
  const [participantsModalVisible, setParticipantsModalVisible] = useState(false);
  const [participantsLoading, setParticipantsLoading] = useState(false);
  const [inviteModalVisible, setInviteModalVisible] = useState(false);
  const [photoSnapshot, setPhotoSnapshot] = useState<PhotoMysterySnapshot | null>(null);
  const photoMysteryState = photoSnapshot && photoSnapshot.barathonId === barathon?.id ? photoSnapshot.state : null;
  const [photoModalVisible, setPhotoModalVisible] = useState(false);
  const [friendLocations, setFriendLocations] = useState<Record<number, ParticipantLocation>>({});
  const [isSousSolMode, setIsSousSolMode] = useState(false);
  const [barathonWsConnected, setBarathonWsConnected] = useState(false);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [currentUserId, setCurrentUserId] = useState<number | undefined>(undefined);
  const lastLocationSentRef = useRef<{ lat: number; lng: number; time: number } | null>(null);

  function updatePhotoSnapshot(incoming: PhotoMysterySnapshot) {
    setPhotoSnapshot(current => {
      const previous = current?.barathonId === incoming.barathonId ? current.state : null;
      const result = reconcilePhotoMysteryState(previous, incoming.state, incoming.barathonId, incoming.barathonId);
      return result.shouldUpdate ? { ...incoming, state: result.nextState } : current;
    });
  }

  useEffect(() => {
    getOfflineActionsQueue()
      .then((q) => setPendingOfflineCount(q.length))
      .catch(() => {});
  }, [isSousSolMode]);

  useEffect(() => {
    if (!barathon?.id) return;
    let isMounted = true;
    const loadPhoto = async () => {
      try {
        const s = await fetchPhotoMysteryState(barathon.id);
        if (isMounted) updatePhotoSnapshot({ barathonId: barathon.id, state: s });
      } catch {}
    };
    loadPhoto();
    const timer = setInterval(loadPhoto, 30000);
    return () => {
      isMounted = false;
      clearInterval(timer);
    };
  }, [barathon?.id]);
    
  useEffect(() => {
    let cancelled = false;
    sessionEnded.current = false;
    setTimerSample(null);
    setDurationEditor(null);
    void loadBarathon(() => !cancelled && !sessionEnded.current);
    return () => {
      cancelled = true;
      reconciliationSequence.current += 1;
      reconciliationAbort.current?.abort();
    };
  }, [params.barathonId]);

  // Loads active itinerary and timer together, with the same clock sampling as reconciliation.
  async function loadBarathon(isCurrent: () => boolean) {
    try {
      setLoading(true);

      const sent = sampleStopTimerClock();
      const data =
        typeof params.barathonId === 'string' && params.barathonId
          ? await getBarathonById(Number(params.barathonId))
          : await getMyActiveBarathon();

      if (!isCurrent()) return;
      if (!data) {
        const cached = await getCachedBarathon();
        if (!isCurrent()) return;
        if (cached && (!params.barathonId || String(cached.id) === params.barathonId)) {
          setBarathon({ ...cached, can_end: false });
          setIsSousSolMode(true);
          return;
        }
        Alert.alert('Information', 'Aucun barathon actif trouvé.');
        return;
      }

      setBarathon(data);
      applyTimerSample(data, sent);
      void saveCachedBarathon(data);

      if (data?.id) {
        const token = await getAccessToken();
        if (token) {
          // Fetch the user's specific role to enable/disable certain features like expenses
          const [roleRes, rolesRes, uid] = await Promise.all([
            fetchMyRoleInBarathon(data.id, token).catch(() => ({ role: null })),
            fetchBarathonRoles(data.id, token).catch(() => [] as AssignedBarathonRole[]),
            getCurrentUserId(),
          ]);

          if (!isCurrent()) return;
          setUserRole(roleRes?.role ?? null);
          setRoles(rolesRes);
          if (uid) {
            setCurrentUserId(uid);
          }
        }
      }
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 403 || status === 404) {
        if (!isCurrent()) return;
        handleRevokedAccess(
          status === 404
            ? "Ce barathon n'existe plus."
            : "Tu n'as plus accès à ce barathon."
        );
        return;
      }
      const cached = await getCachedBarathon();
      if (!isCurrent()) return;
      if (cached && (!params.barathonId || String(cached.id) === params.barathonId)) {
        setBarathon({ ...cached, can_end: false });
        setIsSousSolMode(true);
        Alert.alert(
          'Mode Sous-sol',
          'Impossible de joindre le serveur. Ton barathon a été chargé en mode local (sous-sol).'
        );
        return;
      }
      Alert.alert(
        'Erreur',
        error instanceof Error ? error.message : 'Impossible de charger le barathon actif.'
      );
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }

  function applyTimerSample(data: ActiveBarathonData, sent: ReturnType<typeof sampleStopTimerClock>) {
    const received = sampleStopTimerClock();
    const value = anchorStopTimer(data.stop_timer, sent, received);
    setTimerSample(value ? { barathonId: data.id, value } : null);
    setTimerSeconds(value ? remainingStopSeconds(value, received.monoMs) : null);
    if (AppState.currentState === 'active') setTimerSuspended(false);
  }

  const handleRevokedAccess = useCallback((message: string) => {
    if (sessionEnded.current) return;
    sessionEnded.current = true;
    reconciliationSequence.current += 1;
    reconciliationAbort.current?.abort();
    const revokedId = currentBarathonId.current ?? Number(params.barathonId);
    if (Number.isInteger(revokedId)) void clearCachedBarathon(revokedId);
    stopTrackingRef.current();
    disconnectBarathonSocket();
    setBarathonWsConnected(false);
    setTimerSample(null);
    setFriendLocations({});
    setBarathon(null);
    setParticipantsModalVisible(false);
    Alert.alert('Accès interrompu', message);
    router.replace('/home');
  }, [params.barathonId]);

  const reconcileBarathon = useCallback(async () => {
    const id = barathon?.id;
    if (!id || sessionEnded.current || AppState.currentState === 'background') return;
    setBarathon(previous => previous ? { ...previous, can_end: false } : previous);
    reconciliationAbort.current?.abort();
    const controller = new AbortController();
    reconciliationAbort.current = controller;
    const seq = ++reconciliationSequence.current;
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const token = await getAccessToken();
      if (!token || controller.signal.aborted) return;
      const sent = sampleStopTimerClock();
      const data = await fetchBarathon(id, token, controller.signal);
      if (controller.signal.aborted || sessionEnded.current ||
          seq !== reconciliationSequence.current || currentBarathonId.current !== id) return;

      if (data.status === 'stopped' || data.status === 'completed') {
        sessionEnded.current = true;
        stopTrackingRef.current();
        setBarathonWsConnected(false);
        setTimerSample(null);
        setFriendLocations({});
        router.replace({
          pathname: '/barathon-stop-summary',
          params: {
            barathonId: String(id),
            barathonName: data.name,
            totalStops: String(data.stops.length),
            completedStops: String(data.stops.filter((stop: { is_completed: boolean }) => stop.is_completed).length),
            startDateTimeIso: data.start_datetime,
            endDateTimeIso: data.ended_at || data.end_datetime || new Date().toISOString(),
            stopsJson: JSON.stringify(data.stops),
            source: 'active',
          },
        });
        return;
      }
      setBarathon(data);
      applyTimerSample(data, sent);
    } catch (error) {
      if (controller.signal.aborted || sessionEnded.current ||
          seq !== reconciliationSequence.current || currentBarathonId.current !== id) return;
      const status = (error as { status?: number } | null)?.status;
      if (status === 403 || status === 404) {
        handleRevokedAccess(
          status === 404
            ? "Ce barathon n'existe plus."
            : "Tu as été retiré de ce barathon par l'organisateur."
        );
      }
      // The next reconnect, foreground entry or fallback poll will reconcile again.
    } finally {
      clearTimeout(timeout);
    }
  }, [barathon?.id, handleRevokedAccess]);

  useEffect(() => {
    const id = barathon?.id;
    if (!id) return;
    return subscribeUserSocket(message => {
      if (message?.type === 'BARATHON_ACCESS_CHANGED' && message.barathon_id === id) {
        handleRevokedAccess("Ta session n'est plus autorisée pour ce barathon.");
      } else if (message?.type === 'BARATHON_ADMISSIONS_CHANGED' && message.barathon_id === id) {
        void reconcileBarathon();
      }
    });
  }, [barathon?.id, handleRevokedAccess, reconcileBarathon]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void reconcileBarathon();
      } else {
        reconciliationSequence.current += 1;
        reconciliationAbort.current?.abort();
        setTimerSuspended(true);
      }
    });
    return () => sub.remove();
  }, [reconcileBarathon]);

  const timer = timerSample?.barathonId === barathon?.id ? timerSample?.value ?? null : null;
  useEffect(() => {
    if (!timer || timerSuspended || timer.snapshot.deadline_at_ms === null ||
        timer.snapshot.paused_at_ms !== null) return;
    const interval = setInterval(() => {
      const now = sampleStopTimerClock();
      if (!clockIsContinuous(timer.received, now)) {
        setTimerSuspended(true);
        void reconcileBarathon();
        return;
      }
      setTimerSeconds(remainingStopSeconds(timer, now.monoMs));
    }, 1000);
    return () => clearInterval(interval);
  }, [timer, timerSuspended, reconcileBarathon]);

  const activeStopId = barathon?.stops.find(stop => !stop.is_completed)?.id;
  const timerForActiveStop = !timerSuspended && timer?.snapshot.stop_id === activeStopId
    ? timer?.snapshot ?? null : null;

  async function commandTimer(action: StopTimerAction, duration?: number, automatic = false) {
    if (!barathon || !timerForActiveStop || sessionEnded.current || timerCommandPending.current) return;
    const { stop_id, version } = timerForActiveStop;
    timerCommandPending.current = true;
    setTimerPending(true);
    try {
      await updateStopTimer(barathon.id, stop_id, version, action, duration);
    } catch (error) {
      if (!automatic && currentBarathonId.current === barathon.id) {
        Alert.alert('Chronomètre', error instanceof Error ? error.message : 'Action indisponible.');
      }
    } finally {
      await reconcileBarathon();
      timerCommandPending.current = false;
      setTimerPending(false);
    }
  }

  const tracking = useActiveBarathonTracking({
    barathon,
    timer,
    remainingSeconds: timerForActiveStop ? timerSeconds : null,
    canAutoStart: !timerSuspended,
    roomConnected: barathonWsConnected,
    onAutoStart: () => void commandTimer('start', undefined, true),
  });
  stopTrackingRef.current = tracking.stopTracking;

  // Connect to Barathon WebSocket room for real-time synchronization across participants
  useEffect(() => {
    if (!barathon) {
      return;
    }

    const currentBarathon = barathon;
    let isMounted = true;

    async function initSocket() {
      const token = await getAccessToken();
      if (!token || !isMounted) return;

      connectBarathonSocket({
        apiBaseUrl: API_BASE_URL,
        token,
        barathonId: currentBarathon.id,
        onOpen: () => {
          if (!isMounted) return;
          console.log('[WS][BARATHON] Connected to barathon room:', currentBarathon.id);
          setBarathonWsConnected(true);
          setIsSousSolMode(false);
          void flushOfflineActionsQueue().finally(() => {
            if (isMounted) void reconcileBarathon();
          });
        },
        onClose: (closeCode?: number) => {
          if (!isMounted) return;
          console.log('[WS][BARATHON] Closed barathon room:', currentBarathon.id, closeCode);
          if (closeCode === 1008) {
            handleRevokedAccess("Ta session n'est plus autorisée pour ce barathon.");
            return;
          }
          setBarathonWsConnected(false);
          setBarathon(previous => previous ? { ...previous, can_end: false } : previous);
          lastLocationSentRef.current = null;
          setIsSousSolMode(true);
        },
        onMessage: (message: WSMessage) => {
          if (!isMounted) return;
          console.log('[WS][BARATHON] Event received:', message.type);

          if (message.type === 'BARATHON_STOP_TIMER_UPDATED' ||
              message.type === 'BARATHON_NEXT_STEP' || message.type === 'BARATHON_STOP_COMPLETED') {
            setTimerSample(null);
            void reconcileBarathon();
          } else if (message.type === 'BARATHON_STOP_REPLACED') {
            const { stops, old_name, new_name, reason, user_id, username } = message.payload || {};
            if (stops && Array.isArray(stops)) {
              setBarathon((prev) => (prev ? { ...prev, stops } : null));
            }
            if (user_id !== currentUserId) {
              Alert.alert(
                'Étape modifiée',
                `${username || 'Le maître du trajet'} a remplacé "${old_name}" par "${new_name}" (Raison: ${reason}).`
              );
            }
            void reconcileBarathon();
          } else if (message.type === 'BARATHON_STOP_ADDED') {
            const { stops, added_stop, user_id, username } = message.payload || {};
            if (stops && Array.isArray(stops)) {
              setBarathon((prev) => (prev ? { ...prev, stops } : null));
            }
            if (user_id !== currentUserId) {
              Alert.alert(
                'Nouvelle étape ajoutée',
                `${username || 'Le maître du trajet'} a ajouté "${added_stop?.name ?? 'un nouveau bar'}" au parcours.`
              );
            }
            void reconcileBarathon();
          } else if (message.type === 'BARATHON_PARTICIPANT_JOINED') {
            const newUser = message.payload?.user;
            if (newUser && newUser.id !== currentUserId) {
              Alert.alert(
                'Nouveau participant !',
                `${newUser.username}${newUser.is_guest ? ' (Invité)' : ''} a rejoint le barathon !`
              );
              if (token && currentBarathon.id) {
                fetchBarathonRoles(currentBarathon.id, token)
                  .then((updatedRoles) => {
                    if (isMounted) setRoles(updatedRoles);
                  })
                  .catch(() => {});
              }
              void reconcileBarathon();
            }
          } else if (message.type === 'FRIEND_LOCATION_UPDATE') {
            const loc = message.payload;
            if (loc && loc.user_id !== currentUserId) {
              console.log('[WS][BARATHON] Friend location update received for user:', loc.user_id);
              setFriendLocations((prev) => ({
                ...prev,
                [loc.user_id]: loc,
              }));
            }
          } else if (message.type === 'FRIENDS_LOCATIONS_SNAPSHOT') {
            // Remplacement COMPLET de l'état par le snapshot (élimine tout ami expiré ou déconnecté)
            const list = message.payload?.locations || [];
            const nextLocations: Record<number, ParticipantLocation> = {};
            for (const loc of list) {
              if (loc.user_id !== currentUserId) {
                nextLocations[loc.user_id] = loc;
              }
            }
            console.log('[WS][BARATHON] Friends snapshot applied, count:', Object.keys(nextLocations).length);
            setFriendLocations(nextLocations);
          } else if (message.type === 'FRIEND_LOCATION_EXPIRED') {
            const expiredUserId = message.payload?.user_id;
            if (expiredUserId) {
              console.log('[WS][BARATHON] Friend location expired for user:', expiredUserId);
              setFriendLocations((prev) => {
                if (!prev[expiredUserId]) return prev;
                const updated = { ...prev };
                delete updated[expiredUserId];
                return updated;
              });
            }
          } else if (message.type === 'PHOTO_MYSTERY_UPDATE') {
            if (message.barathon_id === currentBarathon.id) {
              fetchPhotoMysteryState(currentBarathon.id)
                .then((s) => {
                  if (isMounted) updatePhotoSnapshot({ barathonId: currentBarathon.id, state: s });
                })
                .catch(() => {});
            }
          } else if (message.type === 'BARATHON_STOPPED' || message.type === 'BARATHON_FINISHED') {
            sessionEnded.current = true;
            reconciliationSequence.current += 1;
            reconciliationAbort.current?.abort();
            setTimerSample(null);
            void tracking.stopTracking();
            setFriendLocations({});
            const totalStops = currentBarathon.stops.length;
            const completedStopsCount = currentBarathon.stops.filter((s) => s.is_completed).length;

            router.replace({
              pathname: '/barathon-stop-summary',
              params: {
                barathonId: String(currentBarathon.id),
                barathonName: currentBarathon.name,
                totalStops: String(totalStops),
                completedStops: String(completedStopsCount),
                startDateTimeIso: currentBarathon.start_datetime,
                endDateTimeIso: new Date().toISOString(),
                stopsJson: JSON.stringify(currentBarathon.stops),
                source: 'active',
              },
            });
          }
        },
      });
    }

    void initSocket();

    return () => {
      isMounted = false;
      setBarathonWsConnected(false);
      lastLocationSentRef.current = null;
      disconnectBarathonSocket();
    };
  }, [barathon?.id, barathon?.name, reconcileBarathon, handleRevokedAccess]);

  // Broadcast own GPS location over WebSocket (throttled to preserve battery and bandwidth)
  useEffect(() => {
    const loc = tracking.state.currentLocation;
    if (!loc || !barathon?.id || isSousSolMode || !barathonWsConnected) return;

    const now = Date.now();
    const lastSent = lastLocationSentRef.current;
    if (
      !lastSent ||
      now - lastSent.time >= 8000 ||
      Math.abs(loc.latitude - lastSent.lat) > 0.0001 ||
      Math.abs(loc.longitude - lastSent.lng) > 0.0001
    ) {
      const sent = sendBarathonLocation(loc.latitude, loc.longitude);
      if (sent) {
        console.log('[GPS] Location beacon transmitted to barathon room');
        lastLocationSentRef.current = { lat: loc.latitude, lng: loc.longitude, time: now };
      }
    }
  }, [tracking.state.currentLocation, barathon?.id, isSousSolMode, barathonWsConnected]);

  // The existing fallback also recovers timer changes missed across backend workers.
  useEffect(() => {
    if (!barathon?.id) return;
    const interval = setInterval(() => void reconcileBarathon(), 30000);
    return () => clearInterval(interval);
  }, [barathon?.id, reconcileBarathon]);

  const initialRegion: Region = useMemo(() => {
    if (!barathon || barathon.stops.length === 0) {
      return {
        latitude: 43.6047,
        longitude: 1.4442,
        latitudeDelta: 0.08,
        longitudeDelta: 0.08,
      };
    }

    return {
      latitude: barathon.stops[0].latitude,
      longitude: barathon.stops[0].longitude,
      latitudeDelta: 0.03,
      longitudeDelta: 0.03,
    };
  }, [barathon]);

  const phaseLabel = useMemo(() => {
    switch (tracking.state.phase) {
      case 'in_stop':
        return 'Dans le bar';
      case 'paused':
        return 'Chrono en pause';
      case 'overtime':
        return 'Temps dépassé';
      case 'finished':
        return 'Barathon terminé';
      default:
        return 'En route';
    }
  }, [tracking.state.phase]);
    


  // Determines if the user is currently at the final stop of the barathon
  const isLastStop = useMemo(() => {
    if (!barathon) return false;
    return tracking.state.activeStopIndex === barathon.stops.length - 1;
  }, [barathon, tracking.state.activeStopIndex]);

  // Checks if the user has the "Maître des comptes" role to access the expenses feature
  const isMaitreDesComptes = useMemo(() => {
    const roleLower = userRole?.toLowerCase() ?? '';
    return roleLower === 'maître des comptes' || roleLower === 'maitre des comptes';
  }, [userRole]);

  // Checks if the user is the "Maître du trajet" (creator of the barathon, or role containing 'trajet' or 'capitaine')
  const isMaitreDuTrajet = useMemo(() => {
    if (!barathon || !currentUserId) return false;
    if (barathon.created_by_user_id === currentUserId) return true;
    const roleLower = userRole?.toLowerCase() ?? '';
    if (roleLower.includes('trajet') || roleLower.includes('capitaine')) return true;
    const assignedRole = roles.find((r) => r.user_id === currentUserId);
    if (assignedRole) {
      const assignedLower = assignedRole.role_name.toLowerCase();
      if (assignedLower.includes('trajet') || assignedLower.includes('capitaine')) return true;
    }
    return false;
  }, [barathon, currentUserId, userRole, roles]);

  const isCoHost = barathon?.participants?.some(p => p.user.id === currentUserId && p.role === 'co_host') ?? false;
  const canEndCollective = barathon?.can_end === true && !isSousSolMode;
  const canPilot = isMaitreDuTrajet || isCoHost;

  async function handleInvite() {
    if (!barathon) return;
    try {
      // active-view rejects sessions that have ended or have been deleted.
      const fresh = await getBarathonById(barathon.id);
      if (fresh.status !== 'started' || fresh.invitation_mode === 'closed' || !fresh.join_code?.trim()) {
        throw new Error('Ce barathon ne permet plus les invitations.');
      }
      setBarathon(current => current ? { ...current, join_code: fresh.join_code } : current);
      setInviteModalVisible(true);
    } catch (error) {
      Alert.alert('Invitation indisponible', error instanceof Error ? error.message : 'Réessaie plus tard.');
    }
  }

  function handleOpenParticipants() {
    setParticipantsModalVisible(true);
    setParticipantsLoading(true);
    void reconcileBarathon().finally(() => {
      setParticipantsLoading(false);
    });
  }

  // Handles the "Next Step" button press. Either completes the barathon or advances to the next stop
  async function handleNextStep() {
    if (isLastStop && canEndCollective) {
      setEndingMode('finish');
      setStopModalVisible(true);
      return;
    }

    if (!barathon || !tracking.activeStop || routeAdvancePending.current) return;
    const stopId = tracking.activeStop.id;
    routeAdvancePending.current = true;
    try {
      await advanceBarathonNextStep(barathon.id, stopId);
    } catch (error) {
      if (!(error instanceof TypeError)) {
        Alert.alert('Étape indisponible', error instanceof Error ? error.message : 'Réessaie plus tard.');
        await reconcileBarathon();
        return;
      }
      if (isCoHost && !isMaitreDuTrajet) {
        await reconcileBarathon();
        return;
      }
      setIsSousSolMode(true);
      await queueOfflineAction({ type: 'COMPLETE_STOP', barathonId: barathon.id, stopId });
    } finally {
      routeAdvancePending.current = false;
    }
    setTimerSample(null);
    setBarathon((prev) => prev?.id === barathon.id ? {
      ...prev,
      stops: prev.stops.map(stop => stop.id === stopId ? { ...stop, is_completed: true } : stop),
    } : prev);
    void reconcileBarathon();
  }
    
  if (loading || !barathon) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
          <ActivityIndicator size="large" />
        </View>
      </SafeAreaView>
    );
  }
    // Completes the barathon, stops GPS tracking, and navigates to the summary screen
    async function handleConfirmStopBarathon() {
      if (!barathon || !canEndCollective || endingInFlight.current) return;
      endingInFlight.current = true;

      try {
        setStopping(true);

        const currentStop = barathon.stops[tracking.state.activeStopIndex];
        const shouldCompleteCurrent =
          endingMode === 'finish' ||
          tracking.state.phase === 'in_stop' ||
          tracking.state.phase === 'paused' ||
          tracking.state.phase === 'overtime';

        const completeStopId = currentStop && !currentStop.is_completed && shouldCompleteCurrent
          ? currentStop.id : undefined;
        const stopResult = endingMode === 'finish'
          ? await markBarathonFinished(barathon.id, completeStopId)
          : await stopBarathon(barathon.id, completeStopId);
        const summaryStops = barathon.stops.map(stop => stop.id === completeStopId
          ? { ...stop, is_completed: true } : stop);
        await tracking.stopTracking();
          
        const totalStops = barathon.stops.length;
        const completedStopsCount = summaryStops.filter((s) => s.is_completed).length;

        router.replace({
          pathname: '/barathon-stop-summary',
          params: {
            barathonId: String(barathon.id),
            barathonName: barathon.name,
            totalStops: String(totalStops),
            completedStops: String(completedStopsCount),
            startDateTimeIso: barathon.start_datetime,
            endDateTimeIso: stopResult?.ended_at || new Date().toISOString(),
            stopsJson: JSON.stringify(summaryStops),
            source: 'active',
          },
        });
      } catch (error) {
        Alert.alert(
          'Erreur',
          error instanceof Error ? error.message : "Impossible d'arrêter le barathon."
        );
      } finally {
        endingInFlight.current = false;
        setStopping(false);
        setStopModalVisible(false);
      }
    }
  return (
    <View style={styles.safeArea}>
      <View style={styles.container}>
          <ActiveBarathonMap
            barathonId={barathon.id}
            attributionBottom={bottomHeight + insets.bottom + 16}
            initialRegion={initialRegion}
            currentLocation={tracking.state.currentLocation}
            visitedPath={tracking.state.visitedPath}
            allStops={barathon.stops}
            activeStopIndex={tracking.state.activeStopIndex}
            friendLocations={Object.values(friendLocations)}
            currentUserId={currentUserId}
            controlsLayout={headerHeight && bottomHeight ? controlsLayout : undefined}
            rightInset={insets.right}
          />

        <View style={[styles.topOverlay, { top: insets.top + 12, left: insets.left + 12, right: insets.right + 12 }]}
          onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)}>
          <ScrollView style={{ maxHeight: availableHeight * 0.30 }} bounces={false}>
          <ActiveBarathonHeader
            title={barathon.name}
            stepLabel={`Étape ${tracking.state.activeStopIndex + 1} / ${barathon.stops.length}`}
            phaseLabel={phaseLabel}
            remainingSeconds={tracking.state.remainingSeconds}
            totalBarSeconds={timerForActiveStop?.duration_seconds}
            onRolesPress={() => setRolesModalVisible(true)}
            onParticipantsPress={handleOpenParticipants}
            participantsCount={barathon.participants?.length}
            onInvitePress={barathon.invitation_mode === 'closed' ? undefined : handleInvite}
            onPhotoPress={() => setPhotoModalVisible(true)}
            photoPendingCount={photoMysteryState?.pending_count ?? 0}
            timerPaused={timerForActiveStop?.paused_at_ms != null}
            onTimerPress={timerForActiveStop?.deadline_at_ms === null && !timerPending
              ? () => void commandTimer('start') : undefined}
            onToggleTimerPause={canPilot && timerForActiveStop && !timerPending &&
              (timerForActiveStop.paused_at_ms !== null ||
                (timerForActiveStop.deadline_at_ms !== null && (timerSeconds ?? 0) > 0))
              ? () => void commandTimer(timerForActiveStop.paused_at_ms !== null ? 'resume' : 'pause')
              : undefined}
            onEditTimer={canPilot && timerForActiveStop && !timerPending
              ? () => setDurationEditor({
                  stopId: timerForActiveStop.stop_id,
                  version: timerForActiveStop.version,
                  minutes: String(timerForActiveStop.duration_seconds / 60),
                })
              : undefined}
            onLeavePress={() => { tracking.stopTracking(); router.replace("/planned"); }}
            onStopPress={canEndCollective ? () => { setEndingMode('stop'); setStopModalVisible(true); } : undefined}
            isSousSolMode={isSousSolMode}
            pendingOfflineActionsCount={pendingOfflineCount}
            onExpensesPress={
              isMaitreDesComptes
                ? () =>
                    router.push({
                      pathname: '/barathon-expenses',
                      params: {
                        barathonId: String(barathon.id),
                        currentStopName: tracking.activeStop?.name ?? '',
                      },
                    })
                : undefined
            }
          />
          </ScrollView>
        </View>

        <View style={[styles.bottomOverlay, { bottom: insets.bottom + 12, left: insets.left + 12, right: insets.right + 12 }]}
          onLayout={event => setBottomHeight(event.nativeEvent.layout.height)}>
          <ScrollView style={{ maxHeight: availableHeight * 0.40 }} bounces={false}>
          <ActiveBarathonBottomPanel
            stopName={tracking.activeStop?.name ?? 'Aucun stop'}
            stopType={tracking.activeStop?.stop_type}
            distanceLabel={
              tracking.distanceToActiveStopMeters !== null
                ? `${tracking.distanceToActiveStopMeters} m`
                : '--'
            }
            estimatedMinutes={tracking.estimatedWalkMinutes}
            onOpenGoogleMaps={tracking.openInGoogleMaps}
            onArrivedAtBar={timerForActiveStop?.deadline_at_ms === null && !timerPending
              ? () => void commandTimer('start') : undefined}
            onNextStep={handleNextStep}
            onReplacePress={() => {
              setModifyMode('replace');
              setModifyModalVisible(true);
            }}
            onAddStopPress={() => {
              setModifyMode('add');
              setModifyModalVisible(true);
            }}
            isMaitreDuTrajet={isMaitreDuTrajet}
            isLastStop={isLastStop && canEndCollective}
            isInsideStop={tracking.state.phase !== 'en_route'}
          />
          <RoutingAttribution />
          </ScrollView>
        </View>
      </View>

      <Modal visible={durationEditor !== null} transparent animationType="fade" onRequestClose={() => setDurationEditor(null)}>
        <View style={styles.stopModalOverlay}>
          <View style={styles.stopModalCard}>
            <Text style={styles.stopModalTitle}>Durée de l’étape</Text>
            <TextInput
              accessibilityLabel="Durée en minutes"
              keyboardType="number-pad"
              autoFocus
              placeholder="Minutes"
              style={{ borderColor: '#CBD5E1', borderWidth: 1, borderRadius: 8, padding: 12, marginTop: 12, color: '#111827' }}
              value={durationEditor?.minutes ?? ''}
              onChangeText={(minutes) => setDurationEditor(editor => editor ? { ...editor, minutes } : null)}
            />
            <View style={styles.stopModalButtonsRow}>
            <TouchableOpacity style={styles.stopModalCancelButton} onPress={() => setDurationEditor(null)}>
              <Text style={styles.stopModalCancelButtonText}>Annuler</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.stopModalConfirmButton, { backgroundColor: '#1D4ED8' }]} onPress={() => {
              if (!durationEditor) return;
              const minutes = Number(durationEditor.minutes);
              if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
                Alert.alert('Durée invalide', 'Saisis un nombre entier de minutes entre 1 et 1 440.');
                return;
              }
              if (timerForActiveStop?.stop_id !== durationEditor.stopId ||
                  timerForActiveStop?.version !== durationEditor.version) {
                setDurationEditor(null);
                Alert.alert('Chronomètre', 'Le chrono a changé. Ouvre à nouveau le réglage.');
                return;
              }
              setDurationEditor(null);
              void commandTimer('set_duration', minutes * 60);
            }}>
              <Text style={styles.stopModalConfirmButtonText}>Enregistrer</Text>
            </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <BarathonRolesModal
        visible={rolesModalVisible}
        onClose={() => setRolesModalVisible(false)}
        roles={roles}
        currentUserId={currentUserId}
      />

      <ActiveParticipantsModal
        visible={participantsModalVisible}
        onClose={() => setParticipantsModalVisible(false)}
        barathonId={barathon.id}
        participants={barathon.participants ?? []}
        createdByUserId={barathon.created_by_user_id}
        currentUserId={currentUserId}
        loading={participantsLoading}
        onAdmissionsRefresh={updated => {
          if (sessionEnded.current) return;
          setBarathon(previous => previous?.id === updated.id ? {
            ...previous,
            participants: updated.participants,
            invitation_mode: updated.invitation_mode,
          } : previous);
        }}
        onParticipantRemoved={(updated, removedUserId) => {
          if (sessionEnded.current) return;
          setBarathon((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : updated));
          setRoles((prev) => prev.filter((r) => r.user_id !== removedUserId));
          setFriendLocations((prev) => {
            if (!prev[removedUserId]) return prev;
            const next = { ...prev };
            delete next[removedUserId];
            return next;
          });
          void reconcileBarathon();
        }}
      />

      <ReplaceOrAddStopModal
        visible={modifyModalVisible}
        mode={modifyMode}
        currentStop={tracking.activeStop ?? null}
        lastStop={barathon.stops[barathon.stops.length - 1] ?? null}
        barathonId={barathon.id}
        userLocation={tracking.state.currentLocation}
        onClose={() => setModifyModalVisible(false)}
        onSuccess={(updated) => {
          setTimerSample(null);
          setBarathon(updated);
          void reconcileBarathon();
        }}
      />

      <InviteFriendsModal
        visible={inviteModalVisible}
        onClose={() => setInviteModalVisible(false)}
        joinCode={barathon.join_code || ''}
        barathonName={barathon.name}
        participantsCount={barathon.participants?.length ?? (roles.length || 1)}
        organizer={barathon.participants?.find(p => p.user.id === barathon.created_by_user_id)?.user.username}
        date={barathon.start_datetime}
      />

      <PhotoMysteryModal
        visible={photoModalVisible}
        onClose={() => setPhotoModalVisible(false)}
        barathonId={barathon.id}
        initialSnapshot={photoSnapshot}
        onStateUpdated={updatePhotoSnapshot}
      />

      <Modal
        visible={stopModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => { if (!stopping) setStopModalVisible(false); }}
      >
        <SafeAreaView style={styles.stopModalOverlay}>
          <View style={styles.stopModalCard}>
            <Text style={styles.stopModalTitle}>{endingMode === 'finish' ? 'Terminer le barathon ?' : 'Arrêter le barathon ?'}</Text>
            <Text style={styles.stopModalText}>
              {endingMode === 'finish' ? 'Confirmer la fin de la tournée ?' : 'Veux-tu vraiment interrompre cette tournée ?'}
            </Text>

            <View style={styles.stopModalButtonsRow}>
              <TouchableOpacity
                style={[styles.stopModalCancelButton, navigationControlStyles.action]}
                onPress={() => setStopModalVisible(false)}
                disabled={stopping}
              >
                <Text style={styles.stopModalCancelButtonText}>Annuler</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.stopModalConfirmButton, navigationControlStyles.action]}
                onPress={handleConfirmStopBarathon}
                disabled={stopping || !canEndCollective}
              >
                <Text style={styles.stopModalConfirmButtonText}>
                  {stopping ? 'En cours...' : endingMode === 'finish' ? 'Terminer' : 'Arrêter'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      </Modal>
    </View>
  );
}
