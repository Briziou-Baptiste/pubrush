import { SafeAreaView } from 'react-native-safe-area-context';
import { navigationControlStyles } from '../../../lib/navigation.styles';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import * as Clipboard from 'expo-clipboard';
import { invitationMessage } from '../utils/invitationMessage';
import { Ionicons } from '@expo/vector-icons';
import { Rushy } from '../../../components/Rushy';

type Props = {
  visible: boolean;
  onClose: () => void;
  joinCode: string;
  barathonName: string;
  participantsCount?: number;
  organizer?: string;
  date?: string | null;
  city?: string;
};

// Also used inside the participants modal: iOS must present only one native Modal.
export function InviteFriendsContent({
  onClose,
  joinCode,
  barathonName,
  participantsCount,
  organizer, date, city,
}: Omit<Props, 'visible'>) {
  const [imageLoading, setImageLoading] = useState(true);
  const [imageError, setImageError] = useState(false);

  const cleanCode = joinCode.trim();
  const joinUrl = `https://pubrush.com/join/${encodeURIComponent(cleanCode)}`;
  const qrApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=12&data=${encodeURIComponent(
    joinUrl
  )}`;

  async function handleShare() {
    if (!cleanCode) return;
    const message = invitationMessage({ title: barathonName, organizer, date, city, url: joinUrl });
    try {
      await Share.share({ message, title: `Invitation PubRush : ${barathonName}` });
    } catch {
      try {
        if (!await Clipboard.setStringAsync(message)) throw new Error();
        Alert.alert('Partage', 'Message d’invitation copié.');
      } catch {
        Alert.alert('Partage', 'Impossible de partager. Utilise le code affiché.');
      }
    }
  }

  return (
      <SafeAreaView style={styles.modalOverlay}>
        <View style={styles.modalCard}>
          {/* Header */}
          <View style={styles.headerRow}>
            <Rushy state="invite" size={44} decorative />
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="qr-code-outline" size={20} color="#7C3AED" />
                <Text style={[styles.title, { flexShrink: 1 }]}>Inviter des amis</Text>
              </View>
              <Text style={styles.subtitle}>
                Ramène ta bande en 1 seconde !
              </Text>
            </View>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fermer" onPress={onClose} style={[styles.closeButton, navigationControlStyles.close]}>
              <Ionicons name="close" size={22} color="#4B5563" />
            </TouchableOpacity>
          </View>

          {/* QR Code Container */}
          <View style={styles.qrContainer}>
            {cleanCode && imageLoading && (
              <View style={styles.qrLoader}>
                <ActivityIndicator size="large" color="#2563EB" />
              </View>
            )}
            {cleanCode && !imageError ? <Image
              key={cleanCode}
              source={{ uri: qrApiUrl }}
              style={styles.qrImage}
              contentFit="contain"
              onLoadStart={() => { setImageLoading(true); setImageError(false); }}
              onLoad={() => setImageLoading(false)}
              onError={() => { setImageLoading(false); setImageError(true); }}
            /> : <Text>{cleanCode ? 'QR indisponible. Utilise le code ou partage le lien.' : 'Invitation indisponible : code manquant.'}</Text>}
          </View>

          {/* Join Code Display */}
          <View style={styles.codeCard}>
            <Text style={styles.codeLabel}>CODE DE REJOINTEMENT</Text>
            <Text style={styles.codeValue}>{cleanCode || 'Indisponible'}</Text>
          </View>

          {/* Live participant hint */}
          {typeof participantsCount === 'number' && (
            <View style={styles.participantsBadge}>
              <Ionicons name="people" size={16} color="#2563EB" />
              <Text style={styles.participantsBadgeText}>
                {participantsCount} participant{participantsCount > 1 ? 's' : ''} dans le barathon
              </Text>
            </View>
          )}

          {/* Share Action */}
          <TouchableOpacity
            style={styles.shareButton}
            onPress={handleShare}
            disabled={!cleanCode}
            activeOpacity={0.85}
          >
            <Ionicons name="share-outline" size={20} color="#FFFFFF" />
            <Text style={styles.shareButtonText}>Partager le lien (WhatsApp, SMS...)</Text>
          </TouchableOpacity>

          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 12 }}>
            <Ionicons name="phone-portrait-outline" size={14} color="#64748B" />
            <Text style={[styles.footerNote, { marginTop: 0 }]}>
              Vos amis accèdent directement à une page Web mobile avec la carte, le chrono et leur rôle !
            </Text>
          </View>
        </View>
      </SafeAreaView>
  );
}

export default function InviteFriendsModal({ visible, ...props }: Props) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={props.onClose}>
      {visible && <InviteFriendsContent {...props} />}
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 22,
    width: '100%',
    maxWidth: 380,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    width: '100%',
    marginBottom: 16,
  },
  title: {
    fontSize: 20,
    fontWeight: '800',
    color: '#111827',
  },
  subtitle: {
    fontSize: 13,
    color: '#6B7280',
    marginTop: 2,
    fontWeight: '500',
  },
  closeButton: {
    padding: 6,
    borderRadius: 18,
    backgroundColor: '#F3F4F6',
  },
  qrContainer: {
    width: 220,
    height: 220,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#E5E7EB',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 10,
    marginVertical: 10,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  qrLoader: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrImage: {
    width: '100%',
    height: '100%',
  },
  codeCard: {
    backgroundColor: '#F3F4F6',
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 20,
    alignItems: 'center',
    marginTop: 8,
    marginBottom: 12,
  },
  codeLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#6B7280',
    letterSpacing: 1,
  },
  codeValue: {
    fontSize: 26,
    fontWeight: '900',
    color: '#1E40AF',
    letterSpacing: 2,
    marginTop: 2,
  },
  participantsBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 6,
    marginBottom: 16,
  },
  participantsBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1D4ED8',
  },
  shareButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563EB',
    borderRadius: 16,
    height: 50,
    width: '100%',
    gap: 8,
    shadowColor: '#2563EB',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  shareButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  footerNote: {
    fontSize: 12,
    color: '#9CA3AF',
    textAlign: 'center',
    marginTop: 14,
    lineHeight: 17,
  },
});
