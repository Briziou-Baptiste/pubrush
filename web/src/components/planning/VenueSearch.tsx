"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { request } from "@/lib/barathon/member";
import { WebApiError } from "@/lib/webSession";

export type Venue = { name: string; street?: string; city?: string; latitude: number; longitude: number; stop_type: string };

export default function VenueSearch({ onSelect, onSessionLost, disabled = false, action = "Ajouter" }: {
  onSelect: (venue: Venue) => void; onSessionLost: () => void; disabled?: boolean; action?: string;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Venue[]>([]);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const search = useRef<AbortController | null>(null);
  useEffect(() => () => { search.current?.abort(); search.current = null; }, []);
  async function find(event: FormEvent) {
    event.preventDefault();
    search.current?.abort();
    const controller = new AbortController();
    search.current = controller;
    setError(""); setSearched(false); setResults([]); setLoading(true);
    try {
      const venues = await request<Venue[]>(`/bars/search?q=${encodeURIComponent(query.trim())}`, controller);
      if (search.current === controller) { setResults(venues); setSearched(true); }
    } catch (err) {
      if (search.current !== controller) return;
      if (err instanceof WebApiError && err.status === 401) onSessionLost();
      else setError("Recherche indisponible. Réessaie.");
    } finally { if (search.current === controller) setLoading(false); }
  }
  return <section className="pr-card grid content-start gap-4">
    <h2 className="text-xl font-bold">Rechercher un bar</h2>
    <form className="flex flex-wrap gap-2" onSubmit={find}>
      <input aria-label="Nom ou ville du bar" className="pr-field flex-1" value={query} onChange={event => setQuery(event.target.value)} required minLength={2} />
      <button className="pr-button" disabled={loading || disabled}>{loading ? "Recherche…" : "Rechercher"}</button>
    </form>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {searched && !results.length && <p>Aucun résultat.</p>}
    <ul className="grid gap-2">{results.map((venue, index) => <li key={index} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
      <div><p className="font-bold">{venue.name}</p><p className="text-sm text-slate-400">{[venue.street, venue.city].filter(Boolean).join(", ")}</p></div>
      <button className="pr-button" disabled={disabled} onClick={() => onSelect(venue)}>{action} {venue.name}</button>
    </li>)}</ul>
  </section>;
}
