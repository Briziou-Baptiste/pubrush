import { Link, Stack } from 'expo-router';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Rushy } from '../components/Rushy';
import { BRAND_COLORS as BrandColors } from '../generated/brandTokens';

export default function NotFoundScreen() {
  return (
    <SafeAreaView style={styles.safeArea}>
      <Stack.Screen options={{ title: 'Étape introuvable', headerShown: false }} />
      <View style={styles.card}>
        <Rushy state="not-found" size={140} animate="float" />
        <Text style={styles.kicker}>Erreur 404</Text>
        <Text style={styles.title}>Oups, cette étape est introuvable.</Text>
        <Text style={styles.subtitle}>
          Ce lien n’existe pas ou a été déplacé. Reprends la route avec Rushy.
        </Text>
        <Link href="/home" asChild>
          <TouchableOpacity style={styles.button} accessibilityRole="button">
            <Text style={styles.buttonText}>Retour à l’accueil</Text>
          </TouchableOpacity>
        </Link>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: BrandColors.night,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    alignItems: 'center',
    backgroundColor: BrandColors.surface,
    borderColor: BrandColors.border,
    borderWidth: 1,
    borderRadius: 24,
    padding: 28,
    gap: 10,
  },
  kicker: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: BrandColors.rose,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    color: BrandColors.ivory,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: BrandColors.gray,
    textAlign: 'center',
    marginBottom: 8,
  },
  button: {
    backgroundColor: BrandColors.violet,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 20,
  },
  buttonText: {
    color: BrandColors.ivory,
    fontSize: 15,
    fontWeight: '700',
  },
});
