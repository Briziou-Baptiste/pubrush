import React, { useState, useEffect, useRef } from 'react';
import AdmissionControls from '../../admissions/AdmissionControls';
import type { AdmissionBarathon } from '../../admissions/api';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { navigationControlStyles } from '../../../lib/navigation.styles';
import { removeActiveBarathonParticipant } from '../services/activeBarathon.service';
import type { ActiveBarathonData, ActiveBarathonParticipant } from '../types/activeBarathon.types';

type Props = {
  visible: boolean;
  onClose: () => void;
  barathonId: number;
  participants: ActiveBarathonParticipant[];
  createdByUserId?: number;
  currentUserId?: number;
  loading?: boolean;
  onAdmissionsRefresh?: (updated: AdmissionBarathon) => void;
  onParticipantRemoved: (updated: ActiveBarathonData, removedUserId: number) => void;
};

export default function ActiveParticipantsModal({
  visible,
  onClose,
  barathonId,
  participants,
  createdByUserId,
  currentUserId,
  loading = false,
  onAdmissionsRefresh,
  onParticipantRemoved,
}: Props) {
  const [removingUserId, setRemovingUserId] = useState<number | null>(null);

  const scope = useRef<object | null>(null);
  useEffect(() => {
    scope.current = visible ? {} : null;
    setRemovingUserId(null);
    return () => { scope.current = null; };
  }, [visible, barathonId]);

  const isCreator =
    createdByUserId !== undefined &&
    currentUserId !== undefined &&
    createdByUserId === currentUserId;

  function handleConfirmRemove(userId: number, username: string) {
    if (!isCreator || removingUserId !== null) return;
    const generation = scope.current;
    Alert.alert(
      'Retirer le participant',
      `Es-tu sûr de vouloir retirer ${username} de ce barathon ? Il perdra immédiatement l’accès et sa position disparaîtra de la carte.`,
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: 'Retirer',
          style: 'destructive',
          onPress: () => { if (generation && scope.current === generation) void performRemove(userId); },
        },
      ]
    );
  }

  async function performRemove(userId: number) {
    const generation = scope.current;
    if (!generation) return;
    try {
      setRemovingUserId(userId);
      const updated = await removeActiveBarathonParticipant(barathonId, userId);
      if (scope.current === generation) onParticipantRemoved(updated, userId);
    } catch (error) {
      if (scope.current !== generation) return;
      Alert.alert(
        'Erreur',
        error instanceof Error ? error.message : "Impossible de retirer le participant."
      );
    } finally {
      if (scope.current === generation) setRemovingUserId(null);
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (removingUserId === null) onClose();
      }}
    >
      <SafeAreaView style={styles.modalOverlay}>
        <View style={styles.modalCard}>
          <View style={styles.headerRow}>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="people-outline" size={22} color="#2563EB" />
                <Text style={[styles.title, { flexShrink: 1 }]}>
                  {`Participants (${participants.length})`}
                </Text>
              </View>
              <Text style={styles.subtitle}>
                {isCreator
                  ? 'Gérer les participants et révoquer un accès en direct'
                  : 'Liste des participants du barathon'}
              </Text>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Fermer"
              onPress={onClose}
              disabled={removingUserId !== null}
              style={navigationControlStyles.close}
            >
              <Ionicons name="close" size={22} color="#4B5563" />
            </TouchableOpacity>
          </View>

          {loading && participants.length === 0 ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color="#2563EB" />
              <Text style={styles.loadingText}>Chargement des participants...</Text>
            </View>
          ) : participants.length === 0 ? (
            <View style={styles.emptyContainer}>
              <Ionicons name="people-outline" size={44} color="#93C5FD" />
              <Text style={styles.emptyTitle}>Aucun participant disponible</Text>
              <Text style={styles.emptySubtitle}>
                La liste sera actualisée dès la prochaine synchronisation réseau.
              </Text>
            </View>
          ) : (
            <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
              {visible && currentUserId && <AdmissionControls key={barathonId} id={barathonId}
                userId={currentUserId} onRefresh={onAdmissionsRefresh} />}
              {participants.map((participant) => {
                const user = participant.user;
                const isRowCreator =
                  createdByUserId !== undefined && user.id === createdByUserId;
                const isMe =
                  currentUserId !== undefined && user.id === currentUserId;
                const isRemoving = removingUserId === user.id;
                const canRevoke = isCreator && !isRowCreator && !isMe;

                return (
                  <View
                    key={user.id}
                    style={[styles.card, isMe && styles.cardHighlight]}
                  >
                    <View style={styles.avatarBadge}>
                      <Ionicons
                        name={user.is_guest ? 'globe-outline' : 'person-outline'}
                        size={18}
                        color={user.is_guest ? '#0284C7' : '#2563EB'}
                      />
                    </View>

                    <View style={styles.info}>
                      <Text style={styles.username} numberOfLines={1}>
                        {user.username}
                        {isMe ? ' (Toi)' : ''}
                      </Text>
                      <View style={styles.badgesRow}>
                        {isRowCreator && (
                          <View style={styles.creatorBadge}>
                            <Text style={styles.creatorBadgeText}>Créateur</Text>
                          </View>
                        )}
                        {user.is_guest && (
                          <View style={styles.guestBadge}>
                            <Text style={styles.guestBadgeText}>Invité web</Text>
                          </View>
                        )}
                      </View>
                    </View>

                    {isRemoving ? (
                      <ActivityIndicator size="small" color="#DC2626" />
                    ) : canRevoke ? (
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={`Retirer ${user.username}`}
                        style={styles.removeButton}
                        onPress={() => handleConfirmRemove(user.id, user.username)}
                        disabled={removingUserId !== null}
                        activeOpacity={0.8}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      >
                        <Ionicons name="person-remove-outline" size={14} color="#DC2626" />
                        <Text style={styles.removeButtonText}>Retirer</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxHeight: '80%',
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 20,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  title: {
    fontSize: 18,
    fontWeight: '900',
    color: '#111827',
  },
  subtitle: {
    fontSize: 13,
    color: '#6B7280',
    marginTop: 4,
    fontWeight: '500',
  },
  loadingContainer: {
    paddingVertical: 32,
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: '#6B7280',
    fontWeight: '600',
  },
  emptyContainer: {
    paddingVertical: 32,
    alignItems: 'center',
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#374151',
    marginTop: 10,
  },
  emptySubtitle: {
    marginTop: 6,
    fontSize: 13,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: 18,
    paddingHorizontal: 16,
  },
  list: {
    maxHeight: 340,
    marginVertical: 4,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F9FAFB',
    borderRadius: 16,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 10,
  },
  cardHighlight: {
    backgroundColor: '#EFF6FF',
    borderColor: '#BFDBFE',
  },
  avatarBadge: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#DBEAFE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  info: {
    flex: 1,
    minWidth: 0,
  },
  username: {
    fontSize: 15,
    fontWeight: '800',
    color: '#111827',
  },
  badgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  creatorBadge: {
    backgroundColor: '#EDE9FE',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  creatorBadgeText: {
    color: '#6D28D9',
    fontSize: 11,
    fontWeight: '700',
  },
  guestBadge: {
    backgroundColor: '#E0F2FE',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  guestBadgeText: {
    color: '#0369A1',
    fontSize: 11,
    fontWeight: '700',
  },
  removeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: '#FEE2E2',
    borderWidth: 1,
    borderColor: '#FCA5A5',
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 44,
  },
  removeButtonText: {
    color: '#DC2626',
    fontSize: 13,
    fontWeight: '800',
  },
});
