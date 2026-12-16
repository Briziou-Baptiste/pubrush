import { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { AdmissionButton } from '../../features/admissions/AdmissionControls';

export default function JoinCodeEntry() {
  const [value, setValue] = useState('');
  const code = value.trim().toUpperCase();
  return <View style={{ padding: 24, gap: 16 }}>
    <Text accessibilityRole="header">Rejoindre par code</Text>
    <TextInput value={value} onChangeText={setValue} accessibilityLabel="Code d’invitation"
      autoCapitalize="characters" autoCorrect={false} maxLength={20} placeholder="Code d’invitation"
      style={{ minHeight: 44, padding: 12, borderWidth: 1, borderRadius: 10 }} />
    <AdmissionButton label="Continuer" disabled={!/^[A-Z0-9-]{3,20}$/.test(code)}
      action={() => router.push({ pathname: '/join/[code]', params: { code } })} />
  </View>;
}
