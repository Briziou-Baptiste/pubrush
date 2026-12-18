"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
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
  return (
    <section className="pr-card grid content-start gap-3">
      <h2 className="text-base font-bold text-white">Rechercher un bar</h2>
      <form className="flex flex-wrap gap-2" onSubmit={find}>
        <input
          aria-label="Nom ou ville du bar"
          placeholder="Nom ou ville (ex. Paris)…"
          className="pr-field flex-1"
          value={query}
          onChange={event => setQuery(event.target.value)}
          required
          minLength={2}
        />
        <Button type="submit" disabled={loading || disabled}>
          <Search size={14} aria-hidden />
          {loading ? "Recherche…" : "Rechercher"}
        </Button>
      </form>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      {searched && !results.length && <p className="text-sm text-slate-400">Aucun résultat.</p>}
      {results.length > 0 && (
        <ul className="divide-y divide-slate-800/80">
          {results.map((venue, index) => (
            <li key={index} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-white">{venue.name}</p>
                <p className="truncate text-xs text-slate-400">{[venue.street, venue.city].filter(Boolean).join(", ")}</p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                aria-label={`${action} ${venue.name}`}
                onClick={() => onSelect(venue)}
              >
                {action}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
