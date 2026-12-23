import { useHeaderHeight } from '@react-navigation/elements';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { CommonActions } from '@react-navigation/native';
import type { NavigationProp, ParamListBase } from '@react-navigation/native';
import { useLocalSearchParams, router, useNavigation, useRoute } from 'expo-router';
import { navigationControlStyles } from '../../../lib/navigation.styles';
import { draftParentUpdate } from '../../../lib/navigation';
import RouteSummarySheet from '../components/RouteSummarySheet';
import WalkingDirectionsButton from '../components/WalkingDirectionsButton';
import { getSuggestionsPadding } from '../services/mapLayout.service';
import { selectNearbySuggestions } from '../services/nearbyPlaces.service';
import { appendSelectedStops, getSearchCenter } from '../services/routePlan.service';
import RoutingAttribution from '../components/RoutingAttribution';
import { Rushy } from '../../../components/Rushy';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Alert,
  Modal,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Platform,
  KeyboardAvoidingView,
  Keyboard,
  useWindowDimensions,
} from 'react-native';
import MapView, {
  Circle,
  Marker,
  Polyline,
  Region,
} from 'react-native-maps';
import { Ionicons } from '@expo/vector-icons';

import LocationButton from '../../home/components/LocationButton';
import { useUserLocation } from '../../home/hooks/useUserLocation';
import { styles as homeStyles } from '../../home/styles/home.styles';
import { createBarathonMapStyles as styles } from '../styles/createBarathonMap.styles';
import { StopType, MapFilterItem, BarSearchResult } from '../types/createBarathon.types';
import { fetchBarsSearch, fetchNearbyBarsWithDiagnostics, fetchMapFilters, NearbyDiagnostics } from '../../../lib/api';
import { getAccessToken } from '../../../lib/authStorage';
import {
  getRouteSegmentKey,
  pruneExpiredWalkingSegments,
  ROUTE_REFRESH_MS,
  getRouteLabel,
  RouteSegment,
  getRouteMidpoint,
  optimizeStopOrder,
} from '../services/routing.service';
import { fetchBackendWalkingRoutes } from '../services/backendRouting.service';

type SelectedPoint = {
  id: string;
  name: string;
  stopType: StopType;
  latitude: number;
  longitude: number;
};

const DEFAULT_REGION: Region = {
  latitude: 43.6047,
  longitude: 1.4442,
  latitudeDelta: 0.08,
  longitudeDelta: 0.08,
};


export default function CreateBarathonMapScreen() {
  const headerHeight = useHeaderHeight();
  const safeInsets = useSafeAreaInsets();
  const insets = { ...safeInsets, top: 0 };
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const route = useRoute();
  const { height: windowHeight } = useWindowDimensions();
  const [sheetHeight, setSheetHeight] = useState(0);
  const [topHeight, setTopHeight] = useState(0);
  const mapRef = useRef<MapView | null>(null);
  const hasCenteredInitially = useRef(false);
  const [mapReady, setMapReady] = useState(false);
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 });
  const autoFitPending = useRef(false);
  const userMovedMap = useRef(false);
  const [fitRevision, setFitRevision] = useState(0);
  const [nearbyRevision, setNearbyRevision] = useState(0);
  const [nearbyStatus, setNearbyStatus] = useState<'idle' | 'complete' | 'limited' | 'error'>('idle');
  const [compactSearch, setCompactSearch] = useState(false);
  const markerDiagnostic = useRef<NearbyDiagnostics | null>(null);
  const framingResults = useRef<BarSearchResult[]>([]);



  const params = useLocalSearchParams<{
    name?: string;
    startDateTimeIso?: string;
    travelTime?: string;
    maxTimeInBar?: string;
    initialStopsJson?: string;
    partnerEventId?: string;
    partnerEventName?: string;
  }>();

  const [points, setPoints] = useState<SelectedPoint[]>(() => {
    if (params.initialStopsJson) {
      try {
        const parsed = JSON.parse(params.initialStopsJson);
        if (Array.isArray(parsed)) {
          return parsed.map((s: any) => ({
            id: s.id || `${Date.now()}-${Math.random()}`,
            name: s.name,
            stopType: s.stop_type || s.stopType || 'bar',
            latitude: Number(s.latitude),
            longitude: Number(s.longitude),
          }));
        }
      } catch (e) {
        console.error('[CreateMap] Failed to parse initialStopsJson:', e);
      }
    }
    return [];
  });
  useEffect(() => {
    const state = navigation.getState();
    if (!state) return;
    const update = draftParentUpdate(state.routes, route.key, JSON.stringify(points));
    if (update) navigation.dispatch({ ...CommonActions.setParams(update.params), source: update.key });
    // Also make a directly opened map recoverable through its header fallback.
    navigation.dispatch({ ...CommonActions.setParams({ initialStopsJson: JSON.stringify(points) }), source: route.key });
  }, [navigation, points, route.key]);

  const [pendingPoint, setPendingPoint] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [pointName, setPointName] = useState('');
  const [selectedSuggestion, setSelectedSuggestion] = useState<BarSearchResult | null>(null);
  
  const [mapFilters, setMapFilters] = useState<MapFilterItem[]>([]);
  const [activeFilterKey, setActiveFilterKey] = useState<string>('bar');
  const [loadingFilters, setLoadingFilters] = useState(false);
  const [selectedStopType, setSelectedStopType] = useState<StopType>('bar');
  const [routeSegments, setRouteSegments] = useState<Record<string, RouteSegment>>({});
  const [isRouteListCollapsed, setIsRouteListCollapsed] = useState(false);

  useEffect(() => {
    let active = true;

    if (points.length < 2) {
      setRouteSegments({});
      return;
    }

    // Debounce route queries by 250ms to prevent request storms and 429 errors
    const controller = new AbortController();
    const loadRoutes = async () => {
      setRouteSegments(pruneExpiredWalkingSegments);
      try {
        const updated = await fetchBackendWalkingRoutes(points, { signal: controller.signal });
        if (active) {
          setRouteSegments(updated);
        }
      } catch (err) {
        console.error('[CreateMap] Failed to load backend routes:', err);
      }
    };
    const debounceTimer = setTimeout(loadRoutes, 250);
    const refresh = setInterval(loadRoutes, ROUTE_REFRESH_MS);
    const resume = AppState.addEventListener('change', state => { if (state === 'active') void loadRoutes(); });

    return () => {
      active = false;
      controller.abort();
      clearTimeout(debounceTimer);
      clearInterval(refresh);
      resume.remove();
    };
  }, [points]);

  useEffect(() => {
    async function loadFilters() {
      try {
        setLoadingFilters(true);
        const token = await getAccessToken();
        if (!token) return;
        
        const eventId = params.partnerEventId ? Number(params.partnerEventId) : null;
        const filters = await fetchMapFilters(eventId, token);
        setMapFilters(filters);
        
        if (filters.length > 0) {
          const globalDefault = filters.find(f => f.is_global) || filters[0];
          setActiveFilterKey(globalDefault.key);
          setSelectedStopType(globalDefault.key);
        }
      } catch (err) {
        console.error('Failed to load map filters:', err);
      } finally {
        setLoadingFilters(false);
      }
    }
    loadFilters();
  }, [params.partnerEventId]);

  const { location, heading, permissionGranted, loadingLocation } =
    useUserLocation();

  const textSearchCenter = getSearchCenter(points, location);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<BarSearchResult[]>([]);
  const searchRequestVersion = useRef(0);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [suggestions, setSuggestions] = useState<BarSearchResult[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);



  useEffect(() => {
    const version = ++searchRequestVersion.current;
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    setSearchResults([]);

    const cleanText = searchQuery.trim();
    if (cleanText.length < 2) {
      setSearchResults([]);
      return;
    }

    searchTimeoutRef.current = setTimeout(() => {
      void performSearch(cleanText, version);
    }, 300);

    return () => {
      searchRequestVersion.current += 1;
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, [searchQuery, activeFilterKey, textSearchCenter?.latitude, textSearchCenter?.longitude]);

  function handleSearchChange(text: string) {
    setSearchQuery(text);
  }


  // Performs a text search for bars via the backend proxy
  async function performSearch(query: string, version: number) {
    try {
      const token = await getAccessToken();
      if (!token) return;

      const center = getSearchCenter(points, location);
      const searchLat = center?.latitude;
      const searchLon = center?.longitude;

      // Calls our backend API which in turn queries Photon/OSM with caching and SSL bypass
      const data = await fetchBarsSearch(
        query,
        searchLat,
        searchLon,
        token,
        activeFilterKey
      );

      const parsedResults = data.map((item: any) => ({
        name: item.name,
        street: item.street || '',
        city: item.city || '',
        country: item.country || '',
        latitude: item.latitude,
        longitude: item.longitude,
        stopType: item.stop_type as StopType,
      }));

      if (version === searchRequestVersion.current) setSearchResults(parsedResults);
    } catch (error) {
      console.error('Failed to search bars via backend:', error);
    }
  }

  function handleSelectSearchResult(result: any) {
    setSearchQuery('');
    setSearchResults([]);

    Keyboard.dismiss();
    mapRef.current?.animateToRegion({ latitude: result.latitude, longitude: result.longitude,
      latitudeDelta: 0.006, longitudeDelta: 0.006 }, 800);

    setPendingPoint({
      latitude: result.latitude,
      longitude: result.longitude,
    });
    setPointName(result.name);
    setSelectedStopType(result.stopType);
    setSelectedSuggestion(null);
    setIsRouteListCollapsed(true);
    setModalVisible(true);
  }

  const barathonName =
    typeof params.name === 'string' && params.name.trim()
      ? params.name
      : 'Nouveau barathon';

  const allowedTravelTimeMinutes = useMemo(() => {
    const raw =
      typeof params.travelTime === 'string' ? Number(params.travelTime) : NaN;
    return Number.isFinite(raw) && raw > 0 ? raw : 15;
  }, [params.travelTime]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    autoFitPending.current = true;
    framingResults.current = [];
    markerDiagnostic.current = null;
    setSuggestions([]);
    setSelectedSuggestion(null);
    setNearbyStatus('idle');
    if (points.length === 0) {
      setLoadingSuggestions(false);
      setCompactSearch(false);
      return () => { active = false; controller.abort(); };
    }
    setLoadingSuggestions(true);
    const timeoutId = setTimeout(() => {
      if (!active) return;
      controller.abort();
      setNearbyStatus('error');
      setLoadingSuggestions(false);
    }, 12000);

    async function loadSuggestions() {
      try {
        const token = await getAccessToken();
        if (!active || controller.signal.aborted) return;
        if (!token) throw new Error('session_unavailable');
        const lastPoint = getSearchCenter(points, undefined)!;
        const { items, diagnostics } = await fetchNearbyBarsWithDiagnostics(
          lastPoint.latitude, lastPoint.longitude, allowedTravelTimeMinutes,
          token, activeFilterKey, controller.signal,
        );
        if (!active || controller.signal.aborted) return;
        const filtered = selectNearbySuggestions(items.map((item: any) => ({
          name: item.name, street: item.street || '', city: item.city || '', country: item.country || '',
          latitude: Number(item.latitude), longitude: Number(item.longitude),
          stopType: (item.stop_type || 'bar') as StopType,
          estimatedMinutes: typeof item.estimated_minutes === 'number' ? item.estimated_minutes : undefined,
        })), points, lastPoint, allowedTravelTimeMinutes);
        markerDiagnostic.current = diagnostics;
        framingResults.current = filtered;
        setSuggestions(filtered);
        setNearbyStatus(diagnostics.limited ? 'limited' : 'complete');
      } catch {
        if (active && !controller.signal.aborted) setNearbyStatus('error');
      } finally {
        clearTimeout(timeoutId);
        if (active) setLoadingSuggestions(false);
      }
    }
    void loadSuggestions();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timeoutId);
    };
  }, [points, allowedTravelTimeMinutes, activeFilterKey, nearbyRevision]);

  // Consume a framing request once, after native map/layout and markers are ready.
  // Later pans, layout changes and opening the summary never recenter the map.
  useEffect(() => {
    if (!autoFitPending.current || suggestions !== framingResults.current ||
        !mapReady || loadingSuggestions || !suggestions.length) return;
    if (!mapSize.width || !mapSize.height || !topHeight || !sheetHeight) return;
    const padding = getSuggestionsPadding(mapSize, topHeight, sheetHeight, safeInsets);
    const frame = requestAnimationFrame(() => {
      if (!autoFitPending.current) return;
      if (!padding) {
        if (topHeight && sheetHeight) {
          if (!isRouteListCollapsed) setIsRouteListCollapsed(true);
          else if (!compactSearch) setCompactSearch(true);
        }
        return;
      }
      const center = getSearchCenter(points, undefined);
      if (!center || !mapRef.current) return;
      autoFitPending.current = false;
      mapRef.current.fitToCoordinates([center, ...suggestions], { edgePadding: padding, animated: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [suggestions, points, loadingSuggestions, mapReady, mapSize, topHeight, sheetHeight,
    safeInsets, isRouteListCollapsed, compactSearch, fitRevision]);

  function cancelAutomaticFraming() {
    autoFitPending.current = false;
    userMovedMap.current = true;
  }

  function showSuggestions() {
    Keyboard.dismiss();
    setSelectedSuggestion(null);
    autoFitPending.current = true;
    setFitRevision(value => value + 1);
  }

  function handleAddSuggestedPoint(item: any) {
    setPoints((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random()}`,
        name: item.name,
        stopType: item.stopType,
        latitude: item.latitude,
        longitude: item.longitude,
      },
    ]);
    setSelectedSuggestion(null);

    mapRef.current?.animateToRegion({ latitude: item.latitude, longitude: item.longitude,
      latitudeDelta: 0.006, longitudeDelta: 0.006 }, 800);
  }

  function handleAutoGenerate() {
    if (suggestions.length === 0) {
      Alert.alert(
        'Génération automatique',
        'Aucun bar disponible dans ce rayon. Sélectionnez un premier bar ou augmentez le temps de marche maximal.'
      );
      return;
    }

    const candidates = suggestions.slice(0, 4);
    if (candidates.length < 2) {
      Alert.alert(
        'Génération automatique',
        'Il faut au moins 2 bars disponibles à proximité pour composer un parcours.'
      );
      return;
    }

    const baseStops = points;
    const needed = Math.max(2, 4 - baseStops.length);

    const newAdditions: SelectedPoint[] = candidates.slice(0, needed).map((c) => ({
      id: `${Date.now()}-${Math.random()}`,
      name: c.name,
      stopType: c.stopType || c.stop_type || 'bar',
      latitude: c.latitude,
      longitude: c.longitude,
    }));

    const combined = appendSelectedStops(baseStops, newAdditions);
    setPoints(combined);
    setSelectedSuggestion(null);

    Alert.alert(
      'Parcours généré !',
      `PubRush a composé un barathon de ${combined.length} étapes, en conservant les bars déjà sélectionnés.`
    );
  }


  const startDateTime = useMemo(() => {
    if (!params.startDateTimeIso) return null;
    const d = new Date(params.startDateTimeIso);
    return Number.isNaN(d.getTime()) ? null : d;
  }, [params.startDateTimeIso]);

  const dateLabel = startDateTime
    ? startDateTime.toLocaleDateString('fr-FR')
    : '--/--/----';

  const timeLabel = startDateTime
    ? startDateTime.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
      })
    : '--:--';

  const initialRegion = useMemo(() => {
    const center = getSearchCenter(points, location);
    if (!center) return DEFAULT_REGION;
    return { latitude: center.latitude, longitude: center.longitude,
      latitudeDelta: 0.01, longitudeDelta: 0.01 };
  }, [points, location]);


  useEffect(() => {
    if (!location || !mapReady || hasCenteredInitially.current || points.length || userMovedMap.current) return;
    hasCenteredInitially.current = true;
    mapRef.current?.animateToRegion({ ...location, latitudeDelta: 0.01, longitudeDelta: 0.01 }, 800);
  }, [location, mapReady, points.length]);
    const cannotCreateBarathon = points.length < 2;


  function closeModal() {
    setModalVisible(false);
    setPendingPoint(null);
    setPointName('');
    setSelectedStopType('bar');
  }

  function confirmAddPoint() {
    if (!pendingPoint || !pointName.trim()) return;

    setPoints((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random()}`,
        name: pointName.trim(),
        stopType: selectedStopType,
        latitude: pendingPoint.latitude,
        longitude: pendingPoint.longitude,
      },
    ]);

    closeModal();
  }

  function movePointUp(index: number) {
    if (index <= 0) return;
    setPoints((prev) => {
      const copy = [...prev];
      const temp = copy[index - 1];
      copy[index - 1] = copy[index];
      copy[index] = temp;
      return copy;
    });
  }

  function movePointDown(index: number) {
    if (index >= points.length - 1) return;
    setPoints((prev) => {
      const copy = [...prev];
      const temp = copy[index + 1];
      copy[index + 1] = copy[index];
      copy[index] = temp;
      return copy;
    });
  }

  function handleOptimizeRoute() {
    if (points.length <= 2) return;
    const optimized = optimizeStopOrder(points);
    setPoints(optimized);
    Alert.alert(
      'Parcours optimisé',
      'L’ordre des étapes a été réorganisé selon les distances à vol d’oiseau. Les trajets piétons sont recalculés.'
    );
  }

  function removePoint(id: string) {
    setPoints((prev) => prev.filter((p) => p.id !== id));
  }

  function centerOnUser() {
    if (!location) return;

    cancelAutomaticFraming();
    mapRef.current?.animateToRegion({ ...location, latitudeDelta: 0.006, longitudeDelta: 0.006 }, 600);
  }

  function getTravelTimeTone(estimatedMinutes: number) {
    if (estimatedMinutes > allowedTravelTimeMinutes) {
      return { color: '#EF4444' };
    }

    if (estimatedMinutes >= allowedTravelTimeMinutes - 2) {
      return { color: '#F59E0B' };
    }

    return { color: '#22C55E' };
  }

  const allPolylines = useMemo(() => {
    if (points.length < 2) return [];

    const elements: React.ReactElement[] = [];

    points.slice(0, -1).forEach((point, index) => {
      const nextPoint = points[index + 1];
      const segmentKey = getRouteSegmentKey(point, nextPoint);
      const segment = routeSegments[segmentKey];

      const lat1 = Number(point.latitude);
      const lng1 = Number(point.longitude);
      const lat2 = Number(nextPoint.latitude);
      const lng2 = Number(nextPoint.longitude);

      if (segment?.status === 'unavailable') return;

      if (Number.isNaN(lat1) || Number.isNaN(lng1) || Number.isNaN(lat2) || Number.isNaN(lng2)) {
        return;
      }

      const coords =
        segment?.coordinates && segment.coordinates.length >= 2
          ? segment.coordinates
          : [
              { latitude: lat1, longitude: lng1 },
              { latitude: lat2, longitude: lng2 },
            ];

      // 1. Glow halo behind the route
      elements.push(
        <Polyline
          key={`glow-${segmentKey}`}
          coordinates={coords}
          strokeColor={segment?.status === 'walking' ? 'rgba(16, 185, 129, 0.25)' : 'transparent'}
          strokeWidth={8}
        />
      );

      // 2. High-contrast street pedestrian route
      elements.push(
        <Polyline
          key={`route-${segmentKey}`}
          coordinates={coords}
          strokeColor={segment?.status === 'walking' ? '#10B981' : '#9CA3AF'}
          lineDashPattern={segment?.status === 'walking' ? undefined : [6, 6]}
          strokeWidth={4}
        />
      );

      // 3. Midpoint floating badge with real minutes & meters
      const midpoint = getRouteMidpoint(coords);
      if (midpoint && segment) {
        elements.push(
          <Marker
            key={`badge-${segmentKey}`}
            coordinate={midpoint}
            anchor={{ x: 0.5, y: 0.5 }}
            tracksViewChanges={false}
          >
            <View
              style={{
                backgroundColor: 'rgba(17, 24, 39, 0.92)',
                borderColor: '#10B981',
                borderWidth: 1.5,
                borderRadius: 14,
                paddingHorizontal: 8,
                paddingVertical: 3,
                shadowColor: '#000',
                shadowOpacity: 0.3,
                shadowRadius: 4,
                elevation: 4,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                <Ionicons name="walk" size={10} color="#94A3B8" />
                <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '800' }}>
                  {getRouteLabel(segment)}
                </Text>
              </View>
            </View>
          </Marker>
        );
      }
    });

    return elements;
  }, [points, routeSegments]);

  const getStopTypeLabel = (typeKey: string) => {
    const filter = mapFilters.find((f) => f.key === typeKey);
    if (filter) return filter.label;
    if (typeKey === 'bar') return 'Bar';
    if (typeKey === 'food') return 'Restaurant';
    return typeKey;
  };

  const allMarkers = useMemo(() => {
    const list: React.ReactElement[] = [];

    // 1. Confirmed step markers (Numbered modern badges)
    points.forEach((p, index) => {
      const lat = Number(p.latitude);
      const lng = Number(p.longitude);
      if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
        const isBar = p.stopType === 'bar';
        const pinBgColor = isBar ? '#D97706' : '#DC2626';

        list.push(
          <Marker
            key={`step-marker-${p.id}`}
            coordinate={{ latitude: lat, longitude: lng }}
            anchor={{ x: 0.5, y: 1.0 }}
            tracksViewChanges={false}
            title={`Étape ${index + 1} - ${p.name}`}
            description={`${isBar ? 'Bar' : 'Restaurant'} • Étape confirmée`}
          >
            <View style={styles.customStepMarker}>
              <View style={[styles.stepPinBubble, { backgroundColor: pinBgColor }]}>
                <Text style={styles.stepPinNumber}>{index + 1}</Text>
                <Ionicons name={isBar ? 'beer' : 'restaurant'} size={12} color="#FFFFFF" />
              </View>
              <View style={[styles.stepPinTail, { borderTopColor: pinBgColor }]} />
            </View>
          </Marker>
        );
      }
    });

    // 2. Pending selection marker (Green)
    if (pendingPoint) {
      const lat = Number(pendingPoint.latitude);
      const lng = Number(pendingPoint.longitude);
      if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
        list.push(
          <Marker
            key="pending-point-marker"
            coordinate={{ latitude: lat, longitude: lng }}
            pinColor="green"
            title="Point sélectionné"
            description="Toucher pour configurer l'étape"
          />
        );
      }
    }

    // 3. Suggestions markers (Yellow for Bars, Purple for Restaurants)
    if (points.length > 0) {
      suggestions.forEach((item) => {
        const lat = Number(item.latitude);
        const lng = Number(item.longitude);
        if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
          const isBar = item.stopType === 'bar';
          list.push(
            <Marker
              key={`suggestion-marker-${item.name}-${lat}-${lng}`}
              coordinate={{ latitude: lat, longitude: lng }}
              pinColor={isBar ? 'yellow' : 'purple'}
              onPress={(event) => {
                event.stopPropagation();
                setIsRouteListCollapsed(true);
                setCompactSearch(true);
                setSelectedSuggestion(item);
              }}
            />
          );
        }
      });
    }

    return list;
  }, [points, pendingPoint, suggestions, mapFilters]);

  useEffect(() => {
    const diagnostic = markerDiagnostic.current;
    if (!diagnostic || loadingSuggestions) return;
    markerDiagnostic.current = null;
    const created = allMarkers.filter(marker => String(marker.key).startsWith('suggestion-marker-')).length;
    console.info('[places.nearby]', { provider: diagnostic.provider, raw: diagnostic.rawCount,
      filtered: diagnostic.filteredCount, transmitted: diagnostic.returnedCount,
      mobileFiltered: suggestions.length, markersCreated: created, limited: diagnostic.limited });
  }, [allMarkers, suggestions.length, loadingSuggestions]);

  return (
    <View style={homeStyles.safeArea}>
      <MapView
        ref={mapRef}
        style={homeStyles.map}
        initialRegion={initialRegion}
        onMapReady={() => setMapReady(true)}
        onLayout={event => setMapSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
        onTouchStart={cancelAutomaticFraming}
        onPanDrag={() => { cancelAutomaticFraming(); setIsRouteListCollapsed(true); }}
        showsUserLocation={permissionGranted}
        showsMyLocationButton={false}
        onPress={() => {
          Keyboard.dismiss();
          setIsRouteListCollapsed(true);
          setSelectedSuggestion(null);
        }}
      >
        {[
          ...(points.length > 0 ? [
            <Circle
              key="allowed-travel-radius"
              center={{
                latitude: Number(points[points.length - 1].latitude),
                longitude: Number(points[points.length - 1].longitude),
              }}
              // Radius calculation: 4.8 km/h = 80 meters per minute
              radius={allowedTravelTimeMinutes * 80}
              fillColor="rgba(59, 130, 246, 0.15)"
              strokeColor="rgba(59, 130, 246, 0.4)"
              strokeWidth={2}
            />
          ] : []),
          ...allPolylines,
          ...allMarkers,
        ]}
      </MapView>

      {/* Floating suggestions loading loader */}
      {loadingSuggestions && (
        <View style={{
          position: 'absolute',
          top: topHeight + 24,
          alignSelf: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.95)',
          borderRadius: 20,
          paddingVertical: 8,
          paddingHorizontal: 16,
          flexDirection: 'row',
          alignItems: 'center',
          shadowColor: '#000',
          shadowOpacity: 0.12,
          shadowRadius: 6,
          shadowOffset: { width: 0, height: 3 },
          elevation: 4,
          zIndex: 999,
        }}>
          <Rushy state="searching" size={28} decorative style={{ marginRight: 6 }} />
          <Text style={{ fontSize: 13, color: '#1F2937', fontWeight: '700' }}>
            Rushy cherche des bars…
          </Text>
        </View>
      )}

      <View style={[homeStyles.topBarWrapper, { top: insets.top + 12, left: insets.left + 16, right: insets.right + 16 }]}
        onLayout={event => setTopHeight(event.nativeEvent.layout.height)}>
        <View style={[homeStyles.topBar, compactSearch && { display: 'none' }]}>
          <View style={homeStyles.brandBlock}>
            <View style={styles.stepperHeader}>
              <View style={[styles.stepperBarMini, styles.stepperBarMiniActive]} />
              <View style={[styles.stepperBarMini, styles.stepperBarMiniActive]} />
              <View style={styles.stepperBarMini} />
            </View>
            <Text style={{ fontSize: 11, fontWeight: '700', color: '#2563EB', marginBottom: 2 }}>
              ÉTAPE 2 SUR 3 • CHOIX DES LIEUX
            </Text>
            <Text style={homeStyles.brand}>{barathonName}</Text>
            <Text style={styles.metaText}>
              {dateLabel} à {timeLabel} • Budget {allowedTravelTimeMinutes} min / étape
            </Text>
          </View>
        </View>

        {/* Barre de Recherche de Bars */}
        <View style={{
          marginTop: 10,
          backgroundColor: 'rgba(255,255,255,0.95)',
          borderRadius: 18,
          borderWidth: 1,
          borderColor: 'rgba(255,255,255,0.8)',
          shadowColor: '#000',
          shadowOpacity: 0.1,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 4 },
          elevation: 4,
          padding: 4,
        }}>
          <View style={{
            display: compactSearch ? 'none' : 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: 14,
          }}>
            <Ionicons name="search" size={18} color="#8A8A8A" />
            <TextInput
              placeholder="Rechercher un lieu (ex: Delirium...)"
              placeholderTextColor="#8A8A8A"
              value={searchQuery}
              onChangeText={handleSearchChange}
              onFocus={() => setIsRouteListCollapsed(true)}
              style={{
                flex: 1,
                paddingLeft: 8,
                paddingVertical: 10,
                fontSize: 14,
                color: '#111827',
              }}
            />
          </View>

          {mapFilters.length > 0 && (
            <ScrollView
              horizontal
              style={compactSearch ? { display: 'none' } : undefined}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{
                flexDirection: 'row',
                gap: 8,
                paddingVertical: 8,
                paddingHorizontal: 8,
              }}
            >
              {mapFilters.map((filter) => {
                const isActive = activeFilterKey === filter.key;
                return (
                  <TouchableOpacity
                    key={filter.id}
                    onPress={() => {
                      setActiveFilterKey(filter.key);
                      setSelectedStopType(filter.key);
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      backgroundColor: isActive ? '#3B82F6' : '#F3F4F6',
                      borderRadius: 20,
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderWidth: 1,
                      borderColor: isActive ? '#3B82F6' : '#E5E7EB',
                      shadowColor: '#000',
                      shadowOpacity: isActive ? 0.15 : 0.02,
                      shadowRadius: 4,
                      shadowOffset: { width: 0, height: 2 },
                      elevation: 2,
                      gap: 6,
                    }}
                  >
                    <Ionicons
                      name={filter.icon as any}
                      size={14}
                      color={isActive ? '#FFFFFF' : '#4B5563'}
                    />
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: '600',
                        color: isActive ? '#FFFFFF' : '#4B5563',
                      }}
                    >
                      {filter.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}

          {points.length > 0 && (
            <View style={{ paddingHorizontal: 10, paddingBottom: 4 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
                <Text accessibilityLiveRegion="polite" style={{ flex: 1, fontSize: 12, color: '#4B5563' }}>
                  {loadingSuggestions ? 'Recherche…' : `${suggestions.length} lieux à proximité`}
                </Text>
                {compactSearch && (
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="Ouvrir la recherche de lieux"
                    onPress={() => setCompactSearch(false)}
                    style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="search" size={20} color="#2563EB" />
                  </TouchableOpacity>
                )}
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Voir les lieux à proximité"
                  disabled={!suggestions.length || loadingSuggestions} onPress={showSuggestions}
                  style={{ minHeight: 44, paddingHorizontal: 8, justifyContent: 'center', opacity: suggestions.length ? 1 : 0.4 }}>
                  <Text style={{ color: '#2563EB', fontWeight: '600' }}>Voir</Text>
                </TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Relancer la recherche à proximité"
                  disabled={loadingSuggestions} onPress={() => setNearbyRevision(value => value + 1)}
                  style={{ minHeight: 44, paddingHorizontal: 8, justifyContent: 'center', opacity: loadingSuggestions ? 0.4 : 1 }}>
                  <Text style={{ color: '#2563EB', fontWeight: '600' }}>Relancer</Text>
                </TouchableOpacity>
              </View>
              {(nearbyStatus === 'limited' || nearbyStatus === 'error') && (
                <Text accessibilityLiveRegion="polite" style={{ fontSize: 12, color: '#92400E', paddingBottom: 4 }}>
                  {nearbyStatus === 'limited' ? 'Résultats limités. Relancez ou recherchez un lieu par son nom.'
                    : 'Recherche indisponible. Relancez ou recherchez un lieu par son nom.'}
                </Text>
              )}
            </View>
          )}

          {searchResults.length > 0 && (
            <ScrollView
              style={{
                display: compactSearch ? 'none' : 'flex',
                maxHeight: 180,
                borderTopWidth: 1,
                borderTopColor: '#E5E7EB',
                marginTop: 4,
              }}
              keyboardShouldPersistTaps="handled"
            >
              {searchResults.map((result, idx) => {
                const isBar = result.stopType === 'bar';
                return (
                  <TouchableOpacity
                    key={idx}
                    style={{
                      paddingVertical: 12,
                      paddingHorizontal: 14,
                      borderBottomWidth: idx === searchResults.length - 1 ? 0 : 1,
                      borderBottomColor: '#F3F4F6',
                    }}
                    onPress={() => handleSelectSearchResult(result)}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <Text style={{ fontWeight: '700', color: '#111827', fontSize: 14, flex: 1 }}>
                        {result.name}
                      </Text>
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          backgroundColor: isBar ? '#FEF3C7' : '#FEE2E2',
                          borderColor: isBar ? '#FCD34D' : '#FCA5A5',
                          borderWidth: 1,
                          borderRadius: 8,
                          paddingHorizontal: 8,
                          paddingVertical: 2.5,
                        }}
                      >
                        <Ionicons
                          name={isBar ? 'beer' : 'restaurant'}
                          size={11}
                          color={isBar ? '#92400E' : '#991B1B'}
                        />
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: '700',
                            color: isBar ? '#92400E' : '#991B1B',
                          }}
                        >
                          {isBar ? 'Bar' : 'Restaurant'}
                        </Text>
                      </View>
                    </View>
                    <Text style={{ color: '#6B7280', fontSize: 12, marginTop: 4 }}>
                      {result.city ? `${result.city}, ` : ''}{result.country || ''}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
        </View>
      </View>

      <View style={[homeStyles.locationControlWrapper, { right: insets.right + 12, bottom: insets.bottom + sheetHeight + 32 }]}>
        <LocationButton
          onPress={centerOnUser}
          heading={heading}
          disabled={!permissionGranted || loadingLocation}
        />
      </View>



      {/* Floating Suggestion Preview Card */}
      {selectedSuggestion && isRouteListCollapsed && (
        <View style={[styles.suggestionCard, { bottom: insets.bottom + sheetHeight + 32, right: insets.right + 78 }]}>
          <View style={{ alignItems: 'flex-end' }}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fermer" onPress={() => setSelectedSuggestion(null)} style={navigationControlStyles.close}>
              <Ionicons name="close" size={22} color="#4B5563" />
            </TouchableOpacity>
          </View>
          <View style={styles.suggestionCardTop}>
            <Text style={styles.suggestionCardTitle} numberOfLines={1}>
              {selectedSuggestion.name}
            </Text>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                backgroundColor: selectedSuggestion.stopType === 'bar' ? '#FEF3C7' : '#FEE2E2',
                borderColor: selectedSuggestion.stopType === 'bar' ? '#FCD34D' : '#FCA5A5',
                borderWidth: 1,
                borderRadius: 8,
                paddingHorizontal: 8,
                paddingVertical: 2.5,
              }}
            >
              <Ionicons
                name={selectedSuggestion.stopType === 'bar' ? 'beer' : 'restaurant'}
                size={11}
                color={selectedSuggestion.stopType === 'bar' ? '#92400E' : '#991B1B'}
              />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: '700',
                  color: selectedSuggestion.stopType === 'bar' ? '#92400E' : '#991B1B',
                }}
              >
                {selectedSuggestion.stopType === 'bar' ? 'Bar' : 'Restaurant'}
              </Text>
            </View>
          </View>

          <Text style={styles.suggestionCardSub}>
            {selectedSuggestion.estimatedMinutes != null ? `≈ ${selectedSuggestion.estimatedMinutes} min à pied` : `${selectedSuggestion.distanceMeters} m à vol d’oiseau depuis le bar précédent`}
            {selectedSuggestion.city ? ` • ${selectedSuggestion.city}` : ''}
          </Text>

          <View style={styles.suggestionCardActions}>
            <TouchableOpacity
              style={styles.suggestionAddBtn}
              onPress={() => handleAddSuggestedPoint(selectedSuggestion)}
              activeOpacity={0.85}
            >
              <Ionicons name="add" size={16} color="#FFFFFF" />
              <Text style={styles.suggestionAddBtnText}>Ajouter</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <RouteSummarySheet style={[styles.bottomSheet, {
        bottom: insets.bottom + 12, left: insets.left + 12, right: insets.right + 12,
        maxHeight: Math.min(360, Math.max(190, windowHeight - headerHeight - insets.top - topHeight - insets.bottom - 100)),
      }]} onLayout={event => setSheetHeight(event.nativeEvent.layout.height)}
        collapsed={isRouteListCollapsed} onCollapsedChange={collapsed => { setIsRouteListCollapsed(collapsed); if (!collapsed) setSelectedSuggestion(null); }} count={points.length}
        attribution={<RoutingAttribution hasWalkingRoute={Object.values(routeSegments).some(s => s.status === 'walking')} />}>
        <View style={[styles.sheetHeader, { flexWrap: 'wrap' }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {points.length <= 1 && suggestions.length >= 2 && (
              <TouchableOpacity
                style={styles.magicButton}
                onPress={handleAutoGenerate}
                activeOpacity={0.85}
              >
                <Ionicons name="sparkles" size={13} color="#FFFFFF" />
                <Text style={styles.magicButtonText}>Auto (4 bars)</Text>
              </TouchableOpacity>
            )}
            {points.length >= 3 && (
              <TouchableOpacity
                style={styles.optimizeButton}
                onPress={handleOptimizeRoute}
              >
                <Ionicons name="flash" size={12} color="#B45309" />
                <Text style={styles.optimizeButtonText}>Optimiser</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

          <ScrollView
            style={styles.pointsList}
            contentContainerStyle={styles.pointsListContent}
            showsVerticalScrollIndicator={false}
          >
          {points.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>Aucun lieu sélectionné</Text>
              <Text style={styles.emptySubtitle}>
                Utilise la recherche ci-dessus pour choisir ton premier lieu.
              </Text>
            </View>
          ) : (
            points.map((point, index) => {
              const nextPoint = points[index + 1];
              const segmentKey = nextPoint ? getRouteSegmentKey(point, nextPoint) : null;
              const segment = segmentKey ? routeSegments[segmentKey] : null;

              const estimatedMinutes = nextPoint
                ? segment?.durationMinutes
                : null;

              const tone = estimatedMinutes
                ? getTravelTimeTone(estimatedMinutes)
                : null;


              return (
                <View key={point.id}>
                  <View style={styles.pointCard}>
                    <View style={styles.pointCardHeader}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={styles.pointIndex}>Étape {index + 1}</Text>
                        <View style={styles.stepOrderControls}>
                          <TouchableOpacity
                            onPress={() => movePointUp(index)}
                            disabled={index === 0}
                            style={[styles.orderButton, index === 0 && styles.orderButtonDisabled]}
                          >
                            <Ionicons
                              name="chevron-up"
                              size={14}
                              color={index === 0 ? '#9CA3AF' : '#111827'}
                            />
                          </TouchableOpacity>
                          <TouchableOpacity
                            onPress={() => movePointDown(index)}
                            disabled={index === points.length - 1}
                            style={[
                              styles.orderButton,
                              index === points.length - 1 && styles.orderButtonDisabled,
                            ]}
                          >
                            <Ionicons
                              name="chevron-down"
                              size={14}
                              color={index === points.length - 1 ? '#9CA3AF' : '#111827'}
                            />
                          </TouchableOpacity>
                        </View>
                      </View>

                      <TouchableOpacity onPress={() => removePoint(point.id)}>
                        <Text style={styles.removeText}>Supprimer</Text>
                      </TouchableOpacity>
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, gap: 8 }}>
                      <Text style={[styles.pointName, { flex: 1, marginTop: 0 }]}>{point.name}</Text>
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          backgroundColor: point.stopType === 'bar' ? '#FEF3C7' : '#FEE2E2',
                          borderColor: point.stopType === 'bar' ? '#FCD34D' : '#FCA5A5',
                          borderWidth: 1,
                          borderRadius: 8,
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                        }}
                      >
                        <Ionicons
                          name={point.stopType === 'bar' ? 'beer' : 'restaurant'}
                          size={12}
                          color={point.stopType === 'bar' ? '#92400E' : '#991B1B'}
                        />
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: '700',
                            color: point.stopType === 'bar' ? '#92400E' : '#991B1B',
                          }}
                        >
                          {point.stopType === 'bar' ? 'Bar' : 'Restaurant'}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.pointCoords}>
                      {point.latitude.toFixed(5)} / {point.longitude.toFixed(5)}
                    </Text>
                  </View>

                  {nextPoint ? (
                    <View style={styles.travelBlock}>
                      <Text style={styles.travelArrow}>↓</Text>

                      <View style={styles.travelTextWrapper}>
                        <Text style={styles.travelLine}>
                          <Text style={[styles.travelValue, { color: segment?.status === 'walking' ? tone?.color : '#6B7280' }]}>
                            {getRouteLabel(segment)}
                          </Text>
                        </Text>
                        {segment?.status !== 'walking' && <WalkingDirectionsButton from={point} to={nextPoint} />}
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollView>

        {cannotCreateBarathon && (
          <View style={styles.guidanceCard}>
            <Ionicons name="information-circle" size={15} color="#2563EB" />
            <Text style={styles.guidanceText}>
              Ajoutez au moins 2 lieux pour continuer. Les distances sont à vol d’oiseau sans itinéraire calculé.
            </Text>
          </View>
        )}

        <TouchableOpacity
          style={[
            styles.createButton,
            cannotCreateBarathon && styles.createButtonDisabled,
          ]}
          disabled={cannotCreateBarathon}
          onPress={() => {
            if (cannotCreateBarathon) return;

            router.push({
              pathname: '/create-barathon-recap',
              params: {
                name: barathonName,
                startDateTimeIso: params.startDateTimeIso,
                maxTimeInBar: params.maxTimeInBar,
                travelTime: params.travelTime,
                stopsJson: JSON.stringify(points),
                partnerEventId: params.partnerEventId || '',
              },
            });
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={styles.createButtonText}>Valider mon parcours</Text>
            <Ionicons name="arrow-forward" size={16} color="#FFFFFF" />
          </View>
        </TouchableOpacity>
      </RouteSummarySheet>

      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={closeModal}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={{ flex: 1 }}
        >
          <SafeAreaView style={styles.modalBackdrop}>
            <View style={styles.modalCard}>
              <View style={navigationControlStyles.row}>
                <View style={navigationControlStyles.title}>
                  <Text style={styles.modalTitle}>Ajouter ce lieu au barathon ?</Text>
                </View>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fermer" onPress={closeModal} style={navigationControlStyles.close}>
                  <Ionicons name="close" size={22} color="#4B5563" />
                </TouchableOpacity>
              </View>
              <Text style={{ fontSize: 13, color: '#6B7280', textAlign: 'center', marginBottom: 12 }}>
                Précisez le type d'établissement pour l'intégrer au barathon.
              </Text>

              <TextInput
                value={pointName}
                onChangeText={setPointName}
                placeholder="Nom du lieu"
                placeholderTextColor="#8A8A8A"
                style={styles.input}
              />

              <View style={[styles.stopTypeSelector, { flexWrap: 'wrap', gap: 6, justifyContent: 'center' }]}>
                {mapFilters.map((filter) => {
                  const isSelected = selectedStopType === filter.key;
                  return (
                    <TouchableOpacity
                      key={filter.id}
                      onPress={() => setSelectedStopType(filter.key)}
                      style={[
                        styles.stopTypeButton,
                        { paddingHorizontal: 12, paddingVertical: 8, marginHorizontal: 2, marginBottom: 4 },
                        isSelected && styles.stopTypeButtonActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.stopTypeButtonText,
                          isSelected && styles.stopTypeButtonTextActive,
                        ]}
                      >
                        {filter.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View style={styles.modalActions}>

                <TouchableOpacity
                  onPress={confirmAddPoint}
                  style={[styles.confirmButton, { flex: 1 }, navigationControlStyles.action]}
                >
                  <Text style={styles.confirmButtonText}>Ajouter ce lieu</Text>
                </TouchableOpacity>
              </View>
            </View>
          </SafeAreaView>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}
