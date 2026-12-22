import { fetchJsonWithTimeout } from "@/lib/barathon/http";
import { readWebSession, sessionHeaders, WEB_API, WebApiError, type WebSession } from "@/lib/webSession";

export async function request(
  path: string, options: RequestInit = {}, expectedUserId?: number,
) {
  const controller = new AbortController();
  const method = options.method ?? "GET";
  const headers = new Headers(options.headers);
  if (options.body) headers.set("Content-Type", "application/json");
  if (method !== "GET" && path !== "/auth/login" && path !== "/register") {
    const csrf = await sessionHeaders(controller, expectedUserId);
    headers.set("X-CSRF-Token", csrf["X-CSRF-Token"]);
  }
  const result = await fetchJsonWithTimeout<any>(WEB_API + path, {
    ...options, headers, credentials: "same-origin", cache: "no-store",
  }, controller, undefined, { parseSuccessBody: path !== "/auth/logout" && !path.endsWith("/revoke-access") });
  if (!result.ok) throw new WebApiError(result.status);
  return result.data;
}

export type BetaInvitation = {
  id: number;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  user_id: number | null;
};

export const api = {
  async login(email: string, password: string): Promise<WebSession> {
    return request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  },

  async registrationPolicy(): Promise<{ beta_invite_only: boolean }> {
    return request("/register");
  },

  async register(username: string, email: string, password: string, betaInviteCode?: string) {
    return request("/register", {
      method: "POST",
      body: JSON.stringify({ username, email, password, beta_invite_code: betaInviteCode }),
    });
  },

  async logout(expectedUserId?: number) {
    try {
      await request("/auth/logout", { method: "POST" }, expectedUserId);
    } catch (failure) {
      if (!(failure instanceof WebApiError && failure.status === 401)) throw failure;
    }
  },

  async getMe() {
    const session = await readWebSession();
    if (!session) throw new WebApiError(401);
    return session.user;
  },

  async getMeStats() {
    return request("/me/stats");
  },

  async deleteAccount(expectedUserId: number) {
    return request("/me", { method: "DELETE" }, expectedUserId);
  },

  // Stats
  async getStats() {
    return request('/admin/stats');
  },

  // Users
  async getUsers() {
    return request('/admin/users');
  },

  async getBetaInvitations(): Promise<BetaInvitation[]> {
    return request('/admin/beta-invitations');
  },

  async createBetaInvitation(expiresInHours: number): Promise<BetaInvitation & { code: string }> {
    return request('/admin/beta-invitations', {
      method: 'POST', body: JSON.stringify({ expires_in_hours: expiresInHours }),
    });
  },

  async revokeBetaInvitation(id: number): Promise<BetaInvitation> {
    return request(`/admin/beta-invitations/${id}/revoke`, { method: 'POST' });
  },

  async revokeAccess(userId: number) {
    return request(`/admin/users/${userId}/revoke-access`, { method: 'POST' });
  },

  async toggleAdmin(userId: number) {
    return request(`/admin/users/${userId}/toggle-admin`, {
      method: 'PUT',
    });
  },

  async deleteUser(userId: number) {
    return request(`/admin/users/${userId}`, {
      method: 'DELETE',
    });
  },

  // Partner Events
  async getEvents() {
    return request('/admin/partner-events');
  },

  async createEvent(payload: { name: string; code: string; description?: string; is_active: boolean; start_date?: string | null; end_date?: string | null; requires_ticket?: boolean }) {
    return request('/admin/partner-events', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async updateEvent(eventId: number, payload: { name?: string; code?: string; description?: string; is_active?: boolean; start_date?: string | null; end_date?: string | null; requires_ticket?: boolean }) {
    return request(`/admin/partner-events/${eventId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async deleteEvent(eventId: number) {
    return request(`/admin/partner-events/${eventId}`, {
      method: 'DELETE',
    });
  },

  async getEventTickets(eventId: number) {
    return request(`/admin/partner-events/${eventId}/tickets`);
  },

  async generateEventTickets(eventId: number, count: number) {
    return request(`/admin/partner-events/${eventId}/tickets/generate`, {
      method: 'POST',
      body: JSON.stringify({ count }),
    });
  },

  // Map Filters
  async getFilters() {
    return request('/admin/map-filters');
  },

  async createFilter(payload: { key: string; label: string; icon: string; osm_query: string; google_type?: string; is_global: boolean }) {
    return request('/admin/map-filters', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async updateFilter(filterId: number, payload: { key?: string; label?: string; icon?: string; osm_query?: string; google_type?: string; is_global?: boolean }) {
    return request(`/admin/map-filters/${filterId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async deleteFilter(filterId: number) {
    return request(`/admin/map-filters/${filterId}`, {
      method: 'DELETE',
    });
  },

  // Link / Unlink Filter
  async linkFilter(eventId: number, filterId: number) {
    return request(`/admin/partner-events/${eventId}/filters/${filterId}`, {
      method: 'POST',
    });
  },

  async unlinkFilter(eventId: number, filterId: number) {
    return request(`/admin/partner-events/${eventId}/filters/${filterId}`, {
      method: 'DELETE',
    });
  },

  async getEventSpots(eventId: number) {
    return request(`/admin/partner-events/${eventId}/spots`);
  },

  async createEventSpot(eventId: number, payload: { name: string; spot_type: string; latitude: number; longitude: number; description?: string }) {
    return request(`/admin/partner-events/${eventId}/spots`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async deleteEventSpot(eventId: number, spotId: number) {
    return request(`/admin/partner-events/${eventId}/spots/${spotId}`, {
      method: 'DELETE',
    });
  },

  async searchBars(query: string, lat?: number, lon?: number) {
    let path = `/bars/search?q=${encodeURIComponent(query)}`;
    if (lat !== undefined && lon !== undefined) {
      path += `&lat=${lat}&lon=${lon}`;
    }
    return request(path);
  },

  async getUserRegistrationStats(period: string) {
    return request(`/admin/stats/users-registration?period=${period}`);
  },

  async getAppUsageStats(period: string) {
    return request(`/admin/stats/app-usage?period=${period}`);
  },

  async getEventStats(eventId: number) {
    return request(`/admin/partner-events/${eventId}/stats`);
  },
};


