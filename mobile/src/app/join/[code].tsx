import { useCallback, useRef, useState } from 'react';
import { AppState, Linking, ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { getRandomBytesAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { getAccessToken, getCurrentUserId, saveSession, subscribeToAuthChanges } from '../../lib/authStorage';
import { API_BASE_URL } from '../../lib/api';
import { subscribeUserSocket } from '../../features/active_barathon/services/webSocket.service';
import { AdmissionButton } from '../../features/admissions/AdmissionControls';
import { admissionApi, AdmissionError } from '../../features/admissions/api';
import type { AdmissionBarathon, AdmissionMode, AdmissionState } from '../../features/admissions/api';

type Attempt = { key: string; id?: string; username?: string; created: number };

function watchGuest(id: string, key: string, sync: () => void) {
  const scope = new AbortController();
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout>;
  let heartbeat: ReturnType<typeof setInterval>;
  let deadline: ReturnType<typeof setTimeout>;
  let retries = 0;
  let connecting = false;

  function stopSocket() {
    clearTimeout(deadline);
    clearInterval(heartbeat);
    const previous = socket;
    socket = null;
    previous?.close();
  }

  function retry() {
    clearTimeout(timer);
    if (!scope.signal.aborted && AppState.currentState === 'active') {
      timer = setTimeout(() => void open(), Math.min(30000, 1000 * 2 ** Math.min(retries++, 5)));
    }
  }

  async function open() {
    if (connecting || socket || scope.signal.aborted || AppState.currentState !== 'active') return;
    connecting = true;
    try {
      const { ticket } = await admissionApi<{ ticket: string }>(
        `/admissions/${id}/ws-ticket`, null, scope.signal, {}, 'POST', key,
      );
      if (scope.signal.aborted || AppState.currentState !== 'active') return;
      const base = API_BASE_URL.replace(/^http/i, 'ws').replace(/\/$/, '');
      const current = new WebSocket(`${base}/ws/admissions/${id}?ticket=${encodeURIComponent(ticket)}`);
      socket = current;
      deadline = setTimeout(() => current.close(), 10000);
      current.onopen = () => {
        if (socket !== current) return;
        clearTimeout(deadline);
        retries = 0;
        sync();
        heartbeat = setInterval(() => {
          if (current !== socket || current.readyState !== WebSocket.OPEN) return;
          current.send('{"type":"PING"}');
          deadline = setTimeout(() => current.close(), 10000);
        }, 15000);
      };
      current.onmessage = event => {
        if (current !== socket) return;
        try {
          const message = JSON.parse(event.data);
          if (message?.type === 'PONG') clearTimeout(deadline);
          if (message?.type === 'ADMISSION_STATUS_CHANGED' && message.request_id === id) sync();
        } catch { /* Ignore an invalid frame. */ }
      };
      current.onclose = () => {
        if (socket !== current) return;
        stopSocket();
        sync();
        retry();
      };
    } catch (failure) {
      if (!scope.signal.aborted && failure instanceof AdmissionError && [404, 409].includes(failure.status)) sync();
      retry();
    } finally {
      connecting = false;
    }
  }

  const foreground = AppState.addEventListener('change', next => {
    if (next === 'active') void open();
    else {
      clearTimeout(timer);
      stopSocket();
    }
  });
  void open();
  return () => {
    scope.abort();
    foreground.remove();
    clearTimeout(timer);
    stopSocket();
  };
}

export default function JoinCodeScreen() {
  const { code: raw } = useLocalSearchParams<{ code: string }>();
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return <JoinAttempt key={code} code={code} />;
}

function JoinAttempt({ code }: { code: string }) {
  const [mode, setMode] = useState<AdmissionMode | null>(null);
  const [state, setState] = useState<AdmissionState | null>(null);
  const [guest, setGuest] = useState(false);
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const actions = useRef<(action?: 'status' | 'submit' | 'cancel' | 'forget', name?: string) => void>(() => {});

  useFocusEffect(useCallback(() => {
    const scope = new AbortController();
    let attempt: Attempt | null = null;
    let inFlight = false;
    let dirty = false;
    let leaving = false;
    let stopWaiting: (() => void) | null = null;
    let waitingId: string | undefined;
    let token: string | null = null;
    let storageKey: string | null = null;
    let currentUserId: number | null = null;
    setState(null);
    setMode(null);
    setBusy(true);
    setError('');

    async function run(action: 'status' | 'submit' | 'cancel' | 'forget' = 'status', name?: string) {
      if (scope.signal.aborted || leaving) return;
      if (inFlight) { if (action === 'status') dirty = true; return; }
      inFlight = true;
      setBusy(true);
      setError('');
      try {
        if (!/^[A-Z0-9-]{3,20}$/.test(code)) throw new Error('Code d’invitation invalide.');
        if (storageKey === null) {
          token = await getAccessToken();
          currentUserId = await getCurrentUserId();
          if (scope.signal.aborted) return;
          setGuest(!token);
          storageKey = `pubrush.admission.${currentUserId ?? 'guest'}.${code}`;
          const cached = await SecureStore.getItemAsync(storageKey);
          if (cached) {
            attempt = JSON.parse(cached) as Attempt;
            if (Date.now() - attempt.created >= 7 * 86400000) attempt = null;
          }
        }
        if (action === 'forget') {
          await SecureStore.deleteItemAsync(storageKey);
          attempt = null;
          setState(null);
        }
        if (action === 'submit' && !attempt) {
          const bytes = await getRandomBytesAsync(32);
          const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          attempt = { key, username: token ? undefined : name, created: Date.now() };
          await SecureStore.setItemAsync(storageKey, JSON.stringify(attempt));
        }
        do {
          dirty = false;
          if (!attempt) {
            const result = await admissionApi<{ mode: AdmissionMode }>('/invitations/lookup', null, scope.signal, { join_code: code });
            if (!scope.signal.aborted) setMode(result.mode);
            return;
          }
          let next: AdmissionState;
          try {
            next = attempt.id
              ? await admissionApi<AdmissionState>(`/admissions/${attempt.id}${action === 'cancel' ? '/cancel' : ''}`, token,
                scope.signal, action === 'cancel' ? {} : undefined, undefined, attempt.key)
              : await admissionApi<AdmissionState>('/admissions', token, scope.signal,
                { join_code: code, ...(token ? {} : { username: attempt.username }) }, 'POST', attempt.key);
          } catch (failure) {
            if (!(failure instanceof AdmissionError)) throw failure;
            if (failure.reason === 'ADMISSION_ALREADY_PENDING') next = failure.data as AdmissionState;
            else if (action === 'cancel' && failure.status === 409) { dirty = true; return; }
            else if (failure.status === 404) next = { status: 'cancelled' };
            else throw failure;
          }
          if (scope.signal.aborted) return;
          if (next.id && next.id !== attempt.id) {
            attempt.id = next.id;
            await SecureStore.setItemAsync(storageKey, JSON.stringify(attempt));
            if (scope.signal.aborted) return;
          }
          setState(next);
          if (next.status !== 'pending') {
            stopWaiting?.();
            stopWaiting = null;
            waitingId = undefined;
          } else if (!token && next.id && waitingId !== next.id) {
            waitingId = next.id;
            stopWaiting?.();
            stopWaiting = watchGuest(next.id, attempt.key, () => void run());
          }
          if (next.status === 'approved' && next.barathon_id) {
            const session = token ?? (await admissionApi<{ access_token: string }>(
              `/admissions/${next.id}/session`, null, scope.signal, {}, 'POST', attempt.key,
            )).access_token;
            const barathon = await admissionApi<AdmissionBarathon>(`/${next.barathon_id}`, session, scope.signal);
            if (scope.signal.aborted || await getAccessToken() !== token || scope.signal.aborted) return;
            leaving = true;
            if (!token) await saveSession(session);
            if (scope.signal.aborted) return;
            router.replace({
              pathname: barathon.status === 'started' ? '/active-barathon' : '/barathon-details',
              params: { barathonId: String(barathon.id) },
            });
            return;
          }
        } while (dirty && action === 'status' && !scope.signal.aborted);
      } catch (failure) {
        if (!scope.signal.aborted) {
          if (failure instanceof AdmissionError && attempt?.id &&
            ([403, 404].includes(failure.status) || failure.reason === 'ADMISSION_NOT_APPROVED')) {
            setState({ id: attempt.id, status: 'cancelled' });
          } else {
            setError(failure instanceof AdmissionError ? failure.message : 'Impossible de vérifier l’invitation. Réessaie.');
          }
        }
      } finally {
        inFlight = false;
        if (!scope.signal.aborted && !leaving) {
          setBusy(false);
          if (dirty) void run();
        }
      }
    }

    actions.current = run;
    const userSocket = subscribeUserSocket(message => {
      if (!message || (message.type === 'ADMISSION_STATUS_CHANGED' && message.request_id === attempt?.id)) void run();
    });
    const foreground = AppState.addEventListener('change', next => { if (next === 'active') void run(); });
    const auth = subscribeToAuthChanges(next => {
      if (leaving || next === token) return;
      scope.abort();
      stopWaiting?.();
      setMode(null);
      setState(null);
      setBusy(false);
      setError('Ta session a changé. Rouvre cette invitation.');
    });
    void run();
    return () => {
      scope.abort();
      stopWaiting?.();
      userSocket();
      foreground.remove();
      auth();
    };
  }, [code]));

  return <ScrollView contentContainerStyle={styles.content}>
    <Text accessibilityRole="header" style={styles.title}>
      {state?.status === 'pending' ? 'Demande en attente' : 'Rejoindre un barathon'}
    </Text>
    {state?.status === 'pending' && <Text>L’organisateur ou un co-hôte doit confirmer ton accès.</Text>}
    {state?.status === 'approved' && <Text>Accès accepté. Ouverture du barathon…</Text>}
    {state?.status === 'rejected' && <Text>Ta demande a été refusée.</Text>}
    {state?.status === 'cancelled' && <Text>Ta demande est annulée, expirée ou son accès a été retiré.</Text>}
    {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    {mode && mode !== 'closed' && !state && <>
      {guest && <TextInput value={username} onChangeText={setUsername} style={styles.input} maxLength={30}
        placeholder="Ton prénom ou pseudo" accessibilityLabel="Ton prénom ou pseudo" />}
      <AdmissionButton label={mode === 'manual_approval' ? 'Demander à rejoindre' : 'Rejoindre le barathon'}
        disabled={busy || (guest && username.trim().length < 2)} action={() => actions.current('submit', username.trim())} />
    </>}
    {state?.status === 'pending' && <AdmissionButton label="Annuler ma demande" disabled={busy} action={() => actions.current('cancel')} />}
    {state && ['cancelled', 'rejected'].includes(state.status) &&
      <AdmissionButton label="Saisir une nouvelle demande" disabled={busy} action={() => actions.current('forget')} />}
    <AdmissionButton label="Actualiser" disabled={busy} action={() => actions.current()} />
    {error && !state && <AdmissionButton label="Ouvrir sur le web" action={() => void Linking.openURL(
      `${process.env.EXPO_PUBLIC_WEB_URL || 'https://pubrush.com'}/join/${encodeURIComponent(code)}`,
    )} />}
  </ScrollView>;
}

const styles = StyleSheet.create({
  content: { padding: 24, gap: 16 },
  title: { fontSize: 24, fontWeight: '700' },
  input: { borderWidth: 1, borderColor: '#94A3B8', borderRadius: 10, padding: 12, minHeight: 44 },
});
