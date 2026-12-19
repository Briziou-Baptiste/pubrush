import AdmissionControls from '../../admissions/AdmissionControls';
import { SafeAreaView } from 'react-native-safe-area-context';
import { navigationControlStyles } from '../../../lib/navigation.styles';
import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { BarathonListItem } from '../../barathon_past_planned/types/barathon.types';
import { SearchUserResult } from '../../create_barathon/types/createBarathon.types';
import {
  searchUsers,
  getBarathonDetails,
  addParticipantsToBarathon,
  removeParticipantFromBarathon,
} from '../services/planned.service';
import { InviteFriendsContent } from '../../active_barathon/components/InviteFriendsModal';
import { Ionicons } from '@expo/vector-icons';

type ManageParticipantsModalProps = {
  visible: boolean;
  barathon: BarathonListItem | null;
  currentUserId: number;
  onClose: () => void;
  onUpdated: (updated: any) => void;
};

export default function ManageParticipantsModal({
  visible,
  barathon,
  currentUserId,
  onClose,
  onUpdated,
}: ManageParticipantsModalProps) {
  const [qrModalVisible, setQrModalVisible] = useState(false);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<SearchUserResult[]>([]);
  const [loadingSearch, setLoadingSearch] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [actionUserId, setActionUserId] = useState<number | null>(null);

  const [fullBarathon, setFullBarathon] = useState<any | null>(null);
  const [participants, setParticipants] = useState<any[]>([]);
  const [initialParticipantIds, setInitialParticipantIds] = useState<number[]>([]);

  const barathonId = barathon?.id;
  const creator = fullBarathon?.created_by_user_id === currentUserId;
  const canAdd = creator && fullBarathon?.invitation_mode !== 'closed';
  const scope = useRef<object | null>(null);
  const searchVersion = useRef(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const updateRef = useRef(onUpdated);
  updateRef.current = onUpdated;

  const loadDetails = useCallback(async () => {
    const generation = scope.current;
    if (!barathonId || !generation) return;
    try {
      setLoadingDetails(true);
      const details = await getBarathonDetails(barathonId);
      if (scope.current !== generation) return;
      setFullBarathon(details);
      setParticipants(details.participants);
      setInitialParticipantIds(details.participants.map((p: any) => p.user.id));
    } catch (error) {
      if (scope.current !== generation) return;
      Alert.alert(
        'Chargement impossible',
        error instanceof Error ? error.message : 'Une erreur est survenue.'
      );
      closeRef.current();
    } finally {
      if (scope.current === generation) setLoadingDetails(false);
    }
  }, [barathonId]);

  const handleSearchUsers = useCallback(async (query: string) => {
    const generation = scope.current;
    const version = ++searchVersion.current;
    try {
      setLoadingSearch(true);
      const data = await searchUsers(query);

      if (scope.current !== generation || version !== searchVersion.current) return;
      const existingIds = participants.map((p: any) => p.user.id);
      const filtered = data.filter((candidate) => !existingIds.includes(candidate.id));

      setResults(filtered);
    } catch (error) {
      if (scope.current === generation && version === searchVersion.current) setResults([]);
    } finally {
      if (scope.current === generation && version === searchVersion.current) setLoadingSearch(false);
    }
  }, [participants]);

  useEffect(() => {
    setQrModalVisible(false);
    scope.current = visible && barathonId ? {} : null;
    setActionUserId(null);
    if (scope.current) {
      void loadDetails();
    } else {
      setFullBarathon(null);
      setParticipants([]);
      setInitialParticipantIds([]);
      setSearch('');
      setResults([]);
    }
    return () => { scope.current = null; };
  }, [visible, barathonId, loadDetails]);

  useEffect(() => {
    const timeout = setTimeout(() => {
      const cleanValue = search.trim();

      if (cleanValue.length === 0) {
        setResults([]);
        return;
      }

      void handleSearchUsers(cleanValue);
    }, 250);

    return () => clearTimeout(timeout);
  }, [search, handleSearchUsers]);

  const addedParticipantIds = useMemo(() => {
    return participants
      .map((p) => p.user.id)
      .filter((id) => !initialParticipantIds.includes(id));
  }, [participants, initialParticipantIds]);

  function handleClose() {
    if (actionUserId !== null) return;
    if (!addedParticipantIds.length) { onClose(); return; }
    Alert.alert('Ajouts non validés', 'Fermer et abandonner les participants ajoutés ?', [
      { text: 'Rester', style: 'cancel' },
      { text: 'Abandonner les ajouts', style: 'destructive', onPress: onClose },
    ]);
  }

  async function handleInvite() {
    if (!barathon || loadingDetails || actionUserId !== null) return;
    try {
      setLoadingDetails(true);
      // Revalidate the lifecycle and code rather than sharing stale list data.
      const details = await getBarathonDetails(barathon.id);
      if (!['planned', 'started'].includes(details.status) || !details.join_code?.trim()) {
        throw new Error('Ce barathon ne permet plus les invitations.');
      }
      setFullBarathon(details);
      setQrModalVisible(true);
    } catch (error) {
      Alert.alert('Invitation indisponible', error instanceof Error ? error.message : 'Réessaie plus tard.');
    } finally {
      setLoadingDetails(false);
    }
  }

  function handleAddParticipant(user: SearchUserResult) {
    setParticipants((prev) => [
      ...prev,
      {
        id: Math.random(), // Dummy ID for list rendering key
        role: 'participant',
        user: user,
      },
    ]);
    setSearch('');
    setResults([]);
  }

  async function handleSaveNewParticipants() {
    const generation = scope.current;
    if (!generation || !canAdd || !barathon || addedParticipantIds.length === 0) return;
    try {
      setActionUserId(-999); // Dummy ID for global saving loader
      const updated = await addParticipantsToBarathon(barathon.id, addedParticipantIds);
      if (scope.current !== generation) return;
      setFullBarathon(updated);
      setParticipants(updated.participants);
      setInitialParticipantIds(updated.participants.map((p: any) => p.user.id));
      updateRef.current(updated);
      Alert.alert('Succès', 'Les nouveaux participants ont été ajoutés.');
    } catch (error) {
      if (scope.current !== generation) return;
      Alert.alert(
        'Erreur',
        error instanceof Error ? error.message : "Impossible d'ajouter les participants."
      );
    } finally {
      if (scope.current === generation) setActionUserId(null);
    }
  }

  function handleRemoveParticipantPress(userId: number, username: string) {
    if (!barathon) return;
    const generation = scope.current;
    Alert.alert(
      'Retirer le participant',
      `Es-tu sûr de vouloir retirer ${username} de ce barathon ?`,
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: 'Retirer',
          style: 'destructive',
          onPress: () => { if (generation && scope.current === generation) performRemoveParticipant(userId); },
        },
      ]
    );
  }

  async function performRemoveParticipant(userId: number) {
    const generation = scope.current;
    if (!generation || !creator || !barathon) return;
    try {
      setActionUserId(userId);
      const updated = await removeParticipantFromBarathon(barathon.id, userId);
      if (scope.current !== generation) return;
      setFullBarathon(updated);
      setParticipants(updated.participants);
      setInitialParticipantIds(updated.participants.map((p: any) => p.user.id));
      updateRef.current(updated);
    } catch (error) {
      if (scope.current !== generation) return;
      Alert.alert(
        'Erreur',
        error instanceof Error ? error.message : "Impossible de retirer l'utilisateur."
      );
    } finally {
      if (scope.current === generation) setActionUserId(null);
    }
  }

  function handleRemovePendingParticipant(userId: number) {
    setParticipants((prev) => prev.filter((p) => p.user.id !== userId));
  }

  return (
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        onRequestClose={qrModalVisible ? () => setQrModalVisible(false) : handleClose}
      >
      {qrModalVisible ? (
        <InviteFriendsContent
          onClose={() => setQrModalVisible(false)}
          joinCode={fullBarathon?.join_code || ''}
          barathonName={fullBarathon?.name || ''}
          participantsCount={fullBarathon?.participants?.length}
          organizer={fullBarathon?.participants?.find((p: any) => p.user.id === fullBarathon?.created_by_user_id)?.user.username}
          date={fullBarathon?.start_datetime}
        />
      ) : <SafeAreaView style={styles.overlay}>
        <View style={styles.card}>
          <View style={navigationControlStyles.row}>
            <View style={navigationControlStyles.title}>
              <Text style={styles.title}>{"Gérer les participants"}</Text>
            </View>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fermer" onPress={handleClose} disabled={actionUserId !== null} style={navigationControlStyles.close}>
              <Ionicons name="close" size={22} color="#4B5563" />
            </TouchableOpacity>
          </View>
          {barathon && <Text style={styles.subtitle}>{barathon.name}</Text>}

          {loadingDetails ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" />
            </View>
          ) : (
            <>
              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  backgroundColor: '#EFF6FF',
                  borderWidth: 1.5,
                  borderColor: '#3B82F6',
                  borderRadius: 14,
                  paddingVertical: 12,
                  paddingHorizontal: 16,
                  marginBottom: 14,
                }}
                onPress={handleInvite}
                disabled={actionUserId !== null || !['planned', 'started'].includes(fullBarathon?.status) || fullBarathon?.invitation_mode === 'closed'}
                activeOpacity={0.85}
              >
                <Ionicons name="qr-code-outline" size={18} color="#2563EB" />
                <Text style={{ fontSize: 14, fontWeight: '700', color: '#2563EB' }}>
                  Inviter des amis via QR Code
                </Text>
              </TouchableOpacity>

              {canAdd && <>
              <TextInput
                value={search}
                onChangeText={value => {
                  searchVersion.current++;
                  setLoadingSearch(false);
                  setResults([]);
                  setSearch(value);
                }}
                placeholder="Rechercher un utilisateur"
                placeholderTextColor="#9CA3AF"
                style={styles.searchInput}
              />

              {loadingSearch && (
                <View style={styles.loadingSearchContainer}>
                  <ActivityIndicator size="small" />
                </View>
              )}

              {results.length > 0 && (
                <View style={styles.resultsContainer}>
                  <Text style={styles.sectionHeader}>{"Résultats de recherche"}</Text>
                  <ScrollView style={styles.resultsScrollView} nestedScrollEnabled>
                    {results.map((user) => (
                      <TouchableOpacity
                        key={user.id}
                        onPress={() => handleAddParticipant(user)}
                        style={styles.searchResultCard}
                        disabled={actionUserId !== null}
                      >
                        <Text style={styles.searchResultUsername}>{user.username}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              )}

              {results.length === 0 && search.trim().length > 0 && !loadingSearch && (
                <Text style={styles.emptyText}>{"Aucun utilisateur trouvé."}</Text>
              )}

              </>}

              <Text style={styles.sectionHeader}>
                {`Participants (${participants.length})`}
              </Text>

              <ScrollView style={styles.participantsList} nestedScrollEnabled>
                {visible && barathonId && currentUserId > 0 && <AdmissionControls key={barathonId}
                  id={barathonId} userId={currentUserId} onRefresh={updated => {
                    setFullBarathon(updated);
                    setParticipants(previous => [
                      ...updated.participants,
                      ...previous.filter(p => p.id < 1 && !updated.participants.some(member => member.user.id === p.user.id)),
                    ]);
                    setInitialParticipantIds(updated.participants.map(p => p.user.id));
                  }} />}
                {participants.map((participant: any) => {
                  const isCreator = fullBarathon?.created_by_user_id === participant.user.id;
                  const isCurrentUser = currentUserId === participant.user.id;
                  const isExisting = initialParticipantIds.includes(participant.user.id);
                  const isLoading = actionUserId === participant.user.id;

                  return (
                    <View key={participant.user.id} style={styles.participantCard}>
                      <View style={styles.participantHeader}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.participantUsername}>
                            {participant.user.username} {isCurrentUser ? '(Toi)' : ''}
                          </Text>
                          {!isExisting && (
                            <Text style={styles.pendingBadge}>{"(Ajout en attente)"}</Text>
                          )}
                        </View>

                        {isLoading ? (
                          <ActivityIndicator size="small" />
                        ) : isCreator ? (
                          <Text style={styles.creatorBadge}>{"Créateur"}</Text>
                        ) : isExisting && !creator ? null : isExisting ? (
                          <TouchableOpacity
                            onPress={() =>
                              handleRemoveParticipantPress(
                                participant.user.id,
                                participant.user.username
                              )
                            }
                            disabled={actionUserId !== null}
                          >
                            <Text style={styles.removeText}>{"Supprimer"}</Text>
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            onPress={() => handleRemovePendingParticipant(participant.user.id)}
                            disabled={actionUserId !== null}
                          >
                            <Text style={styles.removePendingText}>{"Retirer"}</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  );
                })}
              </ScrollView>
            </>
          )}

          {canAdd && <TouchableOpacity
            style={[
              styles.saveButton,
              addedParticipantIds.length === 0 || actionUserId !== null || loadingDetails
                ? styles.disabledButton
                : null,
            ]}
            onPress={handleSaveNewParticipants}
            disabled={addedParticipantIds.length === 0 || actionUserId !== null || loadingDetails}
            activeOpacity={0.85}
          >
            {actionUserId === -999 ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.saveButtonText}>{"Valider l'ajout"}</Text>
            )}
          </TouchableOpacity>}
        </View>
      </SafeAreaView>}
    </Modal>
);
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(17,24,39,0.35)',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 20,
    maxHeight: '85%',
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    color: '#111827',
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 15,
    color: '#6B7280',
    marginBottom: 16,
  },
  loadingContainer: {
    paddingVertical: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchInput: {
    height: 48,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 14,
    paddingHorizontal: 14,
    backgroundColor: '#F9FAFB',
    color: '#111827',
    fontSize: 14,
    marginBottom: 12,
  },
  loadingSearchContainer: {
    paddingVertical: 6,
    alignItems: 'center',
  },
  resultsContainer: {
    maxHeight: 180,
    marginBottom: 16,
  },
  resultsScrollView: {
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 16,
    backgroundColor: '#F9FAFB',
  },
  sectionHeader: {
    fontSize: 14,
    fontWeight: '700',
    color: '#374151',
    marginBottom: 8,
    marginTop: 8,
  },
  searchResultCard: {
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  searchResultUsername: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111827',
  },
  emptyText: {
    fontSize: 13,
    color: '#6B7280',
    textAlign: 'center',
    marginVertical: 10,
  },
  participantsList: {
    flexGrow: 0,
    maxHeight: 220,
    marginBottom: 16,
  },
  participantCard: {
    backgroundColor: '#F9FAFB',
    borderRadius: 16,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  participantHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  participantUsername: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111827',
  },
  pendingBadge: {
    fontSize: 11,
    color: '#3B82F6',
    marginTop: 2,
    fontWeight: '500',
  },
  creatorBadge: {
    fontSize: 12,
    fontWeight: '700',
    color: '#22C55E',
  },
  removeText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#EF4444',
  },
  removePendingText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#6B7280',
  },
  saveButton: {
    minHeight: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#10B981',
    marginTop: 8,
    flexDirection: 'row',
  },
  saveButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  disabledButton: {
    backgroundColor: '#E5E7EB',
  },
  closeButton: {
    minHeight: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#111827',
    marginTop: 8,
  },
  closeButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
