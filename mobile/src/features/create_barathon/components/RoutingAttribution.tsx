import { Linking, Text } from 'react-native';

export default function RoutingAttribution({ hasWalkingRoute = false }: { hasWalkingRoute?: boolean }) {
  return (
    <Text style={{ fontSize: 10, color: '#4B5563', paddingVertical: 3, textAlign: 'center' }}>
      {hasWalkingRoute && <Text accessibilityRole="link" onPress={() => void Linking.openURL('https://openrouteservice.org/')}>{'© openrouteservice by HeiGIT | Data from '}</Text>}
      <Text accessibilityRole="link" onPress={() => void Linking.openURL('https://www.openstreetmap.org/copyright')}>{hasWalkingRoute ? 'OpenStreetMap' : '© OpenStreetMap contributors · ODbL'}</Text>
      {' · '}<Text onPress={() => void Linking.openURL('https://www.openstreetmap.org/fixthemap')}>Corriger la carte</Text>
    </Text>
  );
}
