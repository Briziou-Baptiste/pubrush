"use client";

import { useEffect, useState } from "react";
import { api, type BetaInvitation } from "../api";
import { formatFrDateTime, parseApiDate } from "@/lib/dateTime";

function invitationStatus(invitation: BetaInvitation) {
  if (invitation.used_at) return "Utilisée";
  if (invitation.revoked_at) return "Révoquée";
  const expires = parseApiDate(invitation.expires_at);
  if (!expires) return "Date invalide";
  return expires.getTime() <= Date.now() ? "Expirée" : "Disponible";
}

export default function BetaInvitations() {
  const [invitations, setInvitations] = useState<BetaInvitation[]>([]);
  const [hours, setHours] = useState(168);
  const [issuedCode, setIssuedCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.getBetaInvitations().then(items => {
      if (active) setInvitations(items);
    }).catch(() => { if (active) setError("Impossible de charger les invitations."); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setIssuedCode(null);
    try {
      const { code, ...invitation } = await api.createBetaInvitation(hours);
      setIssuedCode(code);
      setInvitations(items => [invitation, ...items]);
    } catch {
      setError("Impossible de créer l’invitation.");
    } finally { setBusy(false); }
  }

  async function revoke(id: number) {
    setBusy(true);
    setError(null);
    setIssuedCode(null);
    try {
      const item = await api.revokeBetaInvitation(id);
      setInvitations(items => items.map(invitation => invitation.id === id ? item : invitation));
    } catch {
      setError("Impossible de révoquer l’invitation.");
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6 text-slate-100">
      <h1 className="text-2xl font-bold">Invitations bêta</h1>
      <form className="flex flex-wrap items-end gap-3" onSubmit={create}>
        <div>
          <label htmlFor="validity" className="block text-sm mb-1">Validité (heures)</label>
          <input className="pr-field" id="validity" type="number" min={1} max={720} required
            value={hours} onChange={event => setHours(Number(event.target.value))} />
        </div>
        <button className="pr-button pr-primary" disabled={busy || issuedCode !== null} type="submit">Créer une invitation</button>
      </form>
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      {issuedCode && (
        <section className="border border-slate-600 rounded-xl p-4 space-y-3">
          <p>Transmets ce code à une seule personne. Il ne sera plus affiché après fermeture.</p>
          <input aria-label="Nouveau code bêta" className="pr-field" readOnly value={issuedCode} onFocus={e => e.target.select()} />
          <button className="pr-button" onClick={() => setIssuedCode(null)}>Fermer</button>
        </section>
      )}
      <div className="overflow-x-auto border border-slate-700 rounded-xl">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-900 text-slate-300"><tr>
            <th className="p-3">ID</th><th className="p-3">Expiration</th><th className="p-3">État</th>
            <th className="p-3">Compte</th><th className="p-3">Action</th>
          </tr></thead>
          <tbody>{invitations.map(invitation => (
            <tr key={invitation.id} className="border-t border-slate-700">
              <td className="p-3">#{invitation.id}</td>
              <td className="p-3">{formatFrDateTime(invitation.expires_at)}</td>
              <td className="p-3">{invitationStatus(invitation)}</td>
              <td className="p-3">{invitation.user_id ?? "—"}</td>
              <td className="p-3">
                {invitationStatus(invitation) === "Disponible" && (
                  <button disabled={busy} className="text-rose-300" onClick={() => revoke(invitation.id)}>Révoquer le code</button>
                )}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!busy && invitations.length === 0 && <p>Aucune invitation.</p>}
      <p className="text-slate-400 text-sm">Un code utilisé ne peut plus être révoqué. Pour retirer l’accès associé, utilise la gestion des utilisateurs.</p>
    </div>
  );
}
