import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { getAccessToken, subscribeToAuthChanges } from '../../lib/authStorage';
import { subscribeUserSocket } from '../active_barathon/services/webSocket.service';
import { admissionApi, AdmissionError, admissionModes } from './api';
import type { AdmissionBarathon, AdmissionMode, Invitation, JoinRequest } from './api';

const styles = StyleSheet.create({
  section: { paddingVertical: 10, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 9, backgroundColor: '#EFF6FF' },
  selected: { backgroundColor: '#BFDBFE' },
  disabled: { opacity: 0.5 },
  label: { color: '#1E3A8A', fontWeight: '600' },
});

export function AdmissionButton({ label, action, disabled = false, selected }: {
  label: string; action: () => void; disabled?: boolean; selected?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled}
    onPress={action} style={[styles.button, selected && styles.selected, disabled && styles.disabled]}>
    <Text style={styles.label}>{label}</Text>
  </Pressable>;
}

export function AdmissionModePicker({ value, onChange, disabled }: {
  value?: AdmissionMode; onChange: (mode: AdmissionMode) => void; disabled?: boolean;
}) {
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={styles.label}>Mode d’admission</Text>
    <View style={styles.row}>{admissionModes.map(({ value: mode, label }) =>
      <AdmissionButton key={mode} label={label} selected={mode === value} disabled={disabled} action={() => onChange(mode)} />,
    )}</View>
  </View>;
}

type Data = { barathon: AdmissionBarathon; settings: Invitation | null; queue: JoinRequest[] };

export default function AdmissionControls({ id, userId, onRefresh }: {
  id: number; userId: number; onRefresh?: (value: AdmissionBarathon & { join_code?: string | null }) => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const commands = useRef<{ reload: () => void; mutate: (suffix: string, body: object, method?: string) => void } | null>(null);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;

  useEffect(() => {
    const scope = new AbortController();
    const prefix = `/${id}`;
    let reading = false;
    let writing = false;
    let dirty = false;
    let generation = 0;
    setData(null);
    setError('');
    setBusy(false);

    async function reload() {
      if (scope.signal.aborted) return;
      if (reading || writing) { dirty = true; return; }
      reading = true;
      dirty = false;
      const version = generation;
      try {
        const token = await getAccessToken();
        if (!token || scope.signal.aborted) return;
        const barathon = await admissionApi<AdmissionBarathon>(prefix, token, scope.signal);
        const creator = barathon.created_by_user_id === userId;
        const manager = creator || barathon.participants.some(p => p.user.id === userId && p.role === 'co_host');
        if (scope.signal.aborted || version !== generation) return;
        if (!barathon.invitation_mode || !manager || !['planned', 'started'].includes(barathon.status)) {
          setData(null);
          refresh.current?.(barathon);
          return;
        }
        const [queue, settings] = await Promise.all([
          admissionApi<JoinRequest[]>(prefix + '/admissions', token, scope.signal),
          creator ? admissionApi<Invitation>(prefix + '/invitation', token, scope.signal) : null,
        ]);
        if (scope.signal.aborted || version !== generation) return;
        setData({ barathon, queue, settings });
        refresh.current?.(barathon);
      } catch (failure) {
        if (scope.signal.aborted || version !== generation) return;
        if (failure instanceof AdmissionError && [401, 403, 404].includes(failure.status)) setData(null);
        else setError('Impossible d’actualiser les admissions.');
      } finally {
        reading = false;
        if (dirty && !writing) void reload();
      }
    }

    async function mutate(suffix: string, body: object, method?: string) {
      if (writing || scope.signal.aborted) return;
      writing = true;
      generation++;
      setBusy(true);
      setError('');
      try {
        const token = await getAccessToken();
        if (!token || scope.signal.aborted) return;
        await admissionApi(prefix + suffix, token, scope.signal, body, method);
      } catch (failure) {
        if (!scope.signal.aborted) setError(failure instanceof AdmissionError ? failure.message : 'Action non confirmée. Vérifie l’état.');
      } finally {
        writing = false;
        if (!scope.signal.aborted) {
          setBusy(false);
          void reload();
        }
      }
    }

    commands.current = { reload, mutate };
    const ws = subscribeUserSocket(message => {
      if (!message || ('barathon_id' in message && message.barathon_id === id)) void reload();
    });
    const foreground = AppState.addEventListener('change', next => { if (next === 'active') void reload(); });
    const auth = subscribeToAuthChanges(() => {
      scope.abort();
      setData(null);
    });
    void reload();
    return () => {
      scope.abort();
      ws();
      auth();
      foreground.remove();
      commands.current = null;
    };
  }, [id, userId]);

  if (!data && !error) return null;
  const settings = data?.settings;
  return <View style={styles.section}>
    {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    {settings && <>
      <AdmissionModePicker value={settings.mode} disabled={busy} onChange={mode => {
        if (mode === settings.mode) return;
        const update = () => commands.current?.mutate('/invitation', { mode, revision: settings.revision }, 'PATCH');
        if (mode === 'closed') Alert.alert('Fermer les invitations ?', 'Les demandes en attente seront annulées.', [
          { text: 'Annuler', style: 'cancel' }, { text: 'Fermer', onPress: update },
        ]);
        else update();
      }} />
      <Text>{settings.mode === 'closed' ? 'Invitations fermées' : settings.join_code ? `Code · ${settings.join_code}` : 'Code à générer'}</Text>
      <AdmissionButton label="Régénérer le code" disabled={busy} action={() => {
        Alert.alert('Régénérer le code ?', 'Le code actuel et les demandes en attente seront annulés.', [
          { text: 'Annuler', style: 'cancel' },
          { text: 'Régénérer', onPress: () => commands.current?.mutate('/invitation/rotate-code', { revision: settings.revision }) },
        ]);
      }} />
      {data.barathon.participants.filter(p => p.user.id !== userId && !p.user.is_guest).map(p =>
        <AdmissionButton key={p.user.id} disabled={busy}
          label={p.role === 'co_host' ? `Retirer la délégation à ${p.user.username}` : `Nommer ${p.user.username} co-hôte`}
          action={() => commands.current?.mutate(`/participants/${p.user.id}/role`, { role: p.role === 'co_host' ? 'participant' : 'co_host' }, 'PATCH')} />,
      )}
    </>}
    {data && <Text accessibilityRole="header" style={styles.label}>Demandes en attente ({data.queue.length})</Text>}
    {data?.queue.map(item => <View key={item.id} style={styles.section}>
      <Text>{item.username}</Text>
      <View style={styles.row}>
        <AdmissionButton label="Accepter" disabled={busy} action={() => commands.current?.mutate(`/admissions/${item.id}/decision`, { decision: 'approve' })} />
        <AdmissionButton label="Refuser" disabled={busy} action={() => commands.current?.mutate(`/admissions/${item.id}/decision`, { decision: 'reject' })} />
      </View>
    </View>)}
    <AdmissionButton label="Actualiser les admissions" disabled={busy} action={() => commands.current?.reload()} />
  </View>;
}
