import { getAccessToken, subscribeToAuthChanges } from '../lib/authStorage';
import { Stack, router, useNavigationContainerRef, usePathname } from 'expo-router';
import { BackHandler, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { canGoBackToSummaryTarget, fallbackRoute, navigationTitles, NavigationRoute, replaceRootRoute, routeToHref } from '../lib/navigation';
import { useEffect, useState } from 'react';

import {
  connectUserSocket,
  disconnectUserSocket,
  WSMessage,
} from '../features/active_barathon/services/webSocket.service';
import { initializeLocationCache } from '../features/home/hooks/useUserLocation';

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'https://api.pubrush.com';

export default function RootLayout() {
  const navigationRef = useNavigationContainerRef();
  const pathname = usePathname();
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigationRef.isReady()) return false;
      const route = navigationRef.getCurrentRoute() as NavigationRoute | undefined;
      if (!route || !navigationTitles[route.name]) return false;
      const stateRoutes = navigationRef.getState?.()?.routes as NavigationRoute[] | undefined;
      if (route.name === 'barathon-stop-summary') {
        if (navigationRef.canGoBack() && (!stateRoutes || canGoBackToSummaryTarget(stateRoutes, route))) return false;
        replaceRootRoute(router, fallbackRoute(route.name, route.params));
        return true;
      }
      if (navigationRef.canGoBack()) return false;
      const destination = route.name === 'join/index' && !token ? { name: 'login' } : fallbackRoute(route.name, route.params);
      router.replace(routeToHref(destination));
      return true;
    });
    return () => listener.remove();
  }, [navigationRef, pathname, token]);

  const canWarmLocation = !!pathname && pathname !== '/' && pathname !== '/join' && !pathname.startsWith('/join/');
  useEffect(() => {
    if (canWarmLocation) void initializeLocationCache();
  }, [canWarmLocation]);

  useEffect(() => {
    let isMounted = true;

    const loadToken = async () => {
      try {
        const storedToken = await getAccessToken();
        if (isMounted) {
          setToken(storedToken);
        }
      } catch (error) {
        console.error('[WS][LAYOUT] Failed to load access token from storage', error);
      }
    };

    loadToken();

    const unsubscribe = subscribeToAuthChanges((newToken) => {
      if (isMounted) {
        setToken(newToken);
      }
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {

    if (!token || !API_BASE_URL) {
      disconnectUserSocket();
      return;
    }

    connectUserSocket({
      apiBaseUrl: API_BASE_URL,
      token,
      onMessage: (message: WSMessage) => {
          if (message.type === 'BARATHON_STARTED' && message.barathon_id) {
            replaceRootRoute(router, {
              name: 'active-barathon',
              params: { barathonId: String(message.barathon_id) },
            });
            return;
          }

        if (message.type === 'BARATHON_STOPPED' || message.type === 'BARATHON_FINISHED') {
          replaceRootRoute(router, {
            name: 'barathon-stop-summary',
            params: {
              barathonId: String(message.barathon_id),
              source: 'active',
            },
          });
          return;
        }

        if (message.type === 'BARATHON_LIST_REFRESH') {
          console.log('[WS][LAYOUT] BARATHON_LIST_REFRESH', message.barathon_id);
        }
      },
      onOpen: () => {
        console.log('[WS][LAYOUT] User WebSocket connected');
      },
      onClose: () => {
        console.log('[WS][LAYOUT] User WebSocket closed');
      },
    });

    return () => {
      console.log('[WS][LAYOUT] cleanup -> disconnectUserSocket()');
      disconnectUserSocket();
    };
  }, [token]);

  return (
    <Stack screenOptions={({ route, navigation }) => ({
      headerShown: Boolean(navigationTitles[route.name]),
      title: navigationTitles[route.name],
      headerStyle: { backgroundColor: '#F4F6FA' },
      headerTintColor: '#111827',
      headerShadowVisible: false,
      headerBackVisible: false,
      headerLeft: () => {
        const isSummary = route.name === 'barathon-stop-summary';
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retour"
            onPress={() => {
              if (isSummary) {
                const stateRoutes = navigation.getState?.()?.routes as NavigationRoute[] | undefined;
                if (navigation.canGoBack() && (!stateRoutes || canGoBackToSummaryTarget(stateRoutes, route as NavigationRoute))) {
                  navigation.goBack();
                } else {
                  replaceRootRoute(router, fallbackRoute(route.name, route.params));
                }
                return;
              }
              if (navigation.canGoBack()) navigation.goBack();
              else {
                const destination = route.name === 'join/index' && !token ? { name: 'login' } : fallbackRoute(route.name, route.params);
                router.replace(routeToHref(destination));
              }
            }}
            hitSlop={isSummary ? { top: 8, bottom: 8, left: 8, right: 8 } : undefined}
            style={({ pressed }) => (
              isSummary
                ? {
                    width: 44,
                    height: 44,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: 22,
                    backgroundColor: pressed ? '#E5E7EB' : '#FFFFFF',
                    borderWidth: 1,
                    borderColor: '#E5E7EB',
                  }
                : {
                    width: 48,
                    height: 48,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: 16,
                    backgroundColor: '#111827',
                    opacity: pressed ? 0.7 : 1,
                  }
            )}
          >
            <Ionicons
              name="arrow-back"
              size={isSummary ? 20 : 22}
              color={isSummary ? '#111827' : '#FFFFFF'}
            />
          </Pressable>
        );
      },
    })}>
      <Stack.Screen name="index" />
      <Stack.Screen name="login" />
      <Stack.Screen name="forgot-password" />
      <Stack.Screen name="reset-password" />
      <Stack.Screen name="events" />
      <Stack.Screen name="start-barathon-roles" />
      <Stack.Screen name="register" />
      <Stack.Screen name="home" />
      <Stack.Screen name="planned" options={{ gestureEnabled: false }} />
      <Stack.Screen name="past" />
      <Stack.Screen name="create-barathon" />
      <Stack.Screen name="profile" />
      <Stack.Screen name="profile-details" />
      <Stack.Screen name="create-barathon-map" />
      <Stack.Screen name="create-barathon-recap" />
      <Stack.Screen name="barathon-details" />
      <Stack.Screen name="active-barathon" />
      <Stack.Screen name="barathon-stop-summary" />
      <Stack.Screen name="expenses" />
      <Stack.Screen name="barathon-expenses" />
      <Stack.Screen name="saved-barathons" />
      <Stack.Screen name="partner-event-map" />
    </Stack>
  );
}
