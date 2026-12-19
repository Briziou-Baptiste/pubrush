import { Linking, Text } from 'react-native';

export default function RoutingAttribution({ hasWalkingRoute = false }: { hasWalkingRoute?: boolean }) {
  return (
    <Text style={{ fontSize: 10, color: '#4B5563', paddingVertical: 3, textAlign: 'center' }}>
      <Text accessibilityRole="link" onPress={() => void Linking.openURL('https://www.openstreetmap.org/copyright')}>© OpenStreetMap contributors · ODbL</Text>
      {hasWalkingRoute && <Text onPress={() => void Linking.openURL('https://openrouteservice.org/')}>{' · © openrouteservice by HeiGIT'}</Text>}
      {' · '}<Text onPress={() => void Linking.openURL('https://www.openstreetmap.org/fixthemap')}>Corriger la carte</Text>
    </Text>
  );
}
