import { API_BASE_URL } from '../../lib/api';

export const admissionModes = [
  { value: 'open_code', label: 'Libre par code' },
  { value: 'manual_approval', label: 'Sur approbation' },
  { value: 'closed', label: 'Fermé' },
] as const;

export type AdmissionMode = typeof admissionModes[number]['value'];
export type AdmissionState = {
  id?: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  barathon_id?: number;
};

export type Invitation = { mode: AdmissionMode; revision: number; join_code: string | null };
export type JoinRequest = { id: string; username: string; expires_at: string };
export type AdmissionMember = { id: number; role: string; user: { id: number; username: string; is_guest?: boolean } };
export type AdmissionBarathon = {
  id: number;
  status: string;
  created_by_user_id: number;
  invitation_mode?: AdmissionMode;
  participants: AdmissionMember[];
};

export class AdmissionError extends Error {
  constructor(public status: number, public reason: string | null, public data: unknown) {
    super(status === 403 ? 'Tu n’as plus accès à cette action.'
      : status === 404 ? 'Cette invitation ou demande n’est plus disponible.'
      : status === 429 ? 'Trop de demandes. Réessaie plus tard.'
      : status === 409 ? 'La situation a changé. Vérifie le nouvel état.'
      : 'Impossible de contacter le service d’admission.');
  }
}

export async function admissionApi<T>(path: string, token: string | null, signal: AbortSignal, payload?: object,
  method = payload ? 'POST' : 'GET', key?: string,
): Promise<T> {
  const local = new AbortController();
  const cancel = () => local.abort();
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 8000);
  try {
    const response = await fetch(`${API_BASE_URL}/barathons${path}`, {
      method,
      signal: local.signal,
      cache: 'no-store',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(key ? { 'X-Admission-Key': key } : {}),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const data = await response.json();
    if (!response.ok) throw new AdmissionError(response.status, response.headers.get('X-Error-Code'), data);
    return data as T;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
