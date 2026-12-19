import { getAccessToken } from '../../../lib/authStorage';
import { createBackendWalkingRouter, type BackendRouteOptions, type RoutePoint, type RouteSegment } from './routing.service';

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'https://api.pubrush.com';

const backendRouter = createBackendWalkingRouter({
  baseUrl: API_BASE_URL,
  fetch: (...args) => fetch(...args),
  getAuthHeader: async () => {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  },
});

export function fetchBackendWalkingRoutes(
  points: RoutePoint[],
  options?: BackendRouteOptions | AbortSignal,
): Promise<Record<string, RouteSegment>> {
  return backendRouter.fetchRoutes(points, options);
}
