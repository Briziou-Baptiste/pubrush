"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import MemberSpace, { type MemberProps } from "@/components/MemberSpace";
import { 
  User, 
  Mail, 
  Beer, 
  LogOut, 
  Smartphone,
  Calendar,
  AlertTriangle,
  Trash2,
  Loader2
} from "lucide-react";
import { api } from "../admin/api";
import { WebApiError } from "@/lib/webSession";
import styles from "./profile.module.css";
import Footer from "../../components/Footer";


export default function UserProfile() {
  return <MemberSpace>{props => <Profile {...props} />}</MemberSpace>;
}

function Profile({ user, onSessionLost }: MemberProps) {
  const router = useRouter();
  const [stats, setStats] = useState<{ barathons_created: number; bars_visited: number } | null>();
  // Deletion modal states
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api.getMeStats().then(data => {
      if (current) setStats(data);
    }).catch(error => {
      if (!current) return;
      if (error instanceof WebApiError && error.status === 401) onSessionLost();
      else setStats(null);
    });
    return () => { current = false; };
  }, [user, onSessionLost]);

  const [logoutError, setLogoutError] = useState(false);
  const handleLogout = async () => {
    try {
      await api.logout(user.id);
      router.replace("/login");
    } catch {
      setLogoutError(true);
    }
  };

  const handleDeleteAccount = async () => {
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteAccount(user.id);
      router.push("/");
    } catch (err) {
      setIsDeleting(false);
      setDeleteError(err instanceof Error ? err.message : "Une erreur est survenue lors de la suppression de votre compte.");
    }
  };

  return (
    <>
      <main className="pr-content">
        <div className={styles.wrapper}>
          <div className="flex items-center justify-between flex-wrap gap-4">
            <div>
              <p className="pr-kicker mb-2">Mon compte</p>
              <h1 className="pr-title">Mon profil</h1>
            </div>
            <button onClick={handleLogout} className="pr-button">
              <LogOut size={17} /> Déconnexion
            </button>
          </div>
          {logoutError && <p role="alert" className="text-rose-300">Impossible de confirmer la déconnexion. Réessaie.</p>}

          <div className={styles.grid}>
            {/* Left: Info Card */}
            <div className={styles.leftCol}>
              <div className="pr-card grid gap-6">
                <h2 className={styles.infoTitle}>Informations personnelles</h2>
                
                <div className={styles.infoList}>
                  <div>
                    <span className={styles.infoLabel}>
                      <User className="w-3.5 h-3.5" /> Nom d’utilisateur
                    </span>
                    <p className={styles.infoValue}>{user.username}</p>
                  </div>

                  <div>
                    <span className={styles.infoLabel}>
                      <Mail className="w-3.5 h-3.5" /> Adresse email
                    </span>
                    <p className={styles.infoValue}>{user.email}</p>
                  </div>
                </div>
              </div>

              <div className="pr-card flex items-center gap-4">
                <Smartphone className="shrink-0 text-rose-400" />
                <p className="text-sm text-slate-300">Pour créer un barathon, utilise l’application mobile PubRush.</p>
              </div>
            </div>

            {/* Right: Stats Card */}
            <div className="pr-card grid gap-6 text-center">
              <div className={styles.avatar}>
                {user.username.substring(0, 2)}
              </div>
              
              {stats === undefined ? <p role="status">Chargement…</p> : stats === null ?
                <p role="alert">Statistiques indisponibles.</p> : <div className={styles.statsList}>
                <div className={styles.statBlock}>
                  <p className={styles.statValue}>{stats.barathons_created}</p>
                  <p className={styles.statLabel}>
                    <Calendar className="w-3.5 h-3.5" /> Barathons créés
                  </p>
                </div>

                <div className={styles.statBlock}>
                  <p className={styles.statValue}>{stats.bars_visited}</p>
                  <p className={styles.statLabel}>
                    <Beer className="w-3.5 h-3.5" /> Bars visités
                  </p>
                </div>
              </div>}
            </div>
          </div>

          {/* Danger Zone / Actions sensibles */}
          <div className={styles.dangerCard}>
            <div className={styles.dangerHeader}>
              <div className={styles.dangerIconBox}>
                <AlertTriangle className="w-5 h-5 text-rose-500" />
              </div>
              <div>
                <h2 className={styles.dangerTitle}>Suppression du compte</h2>
                <p className={styles.dangerDesc}>
                  Cette action est irréversible.
                </p>
              </div>
            </div>

            <div className={styles.dangerAction}>
              <div>
                <p className={styles.dangerActionTitle}>Supprimer mon compte</p>
                <p className={styles.dangerActionSubtitle}>
                  Efface immédiatement et définitivement toutes vos données personnelles, barathons et participations (RGPD).
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowDeleteModal(true);
                  setDeleteError(null);
                  setConfirmChecked(false);
                }}
                className={styles.deleteAccountBtn}
              >
                <Trash2 className="w-4 h-4" />
                Supprimer mon compte
              </button>
            </div>
          </div>

        </div>
      </main>

      {/* Confirmation Modal */}
      {showDeleteModal && (
        <div className={styles.modalOverlay} role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div 
            className={styles.modalBackdrop} 
            onClick={() => !isDeleting && setShowDeleteModal(false)} 
          />
          <div className={styles.modalCard}>
            <div className={styles.modalHeader}>
              <div className={styles.modalIconBox}>
                <AlertTriangle className="w-6 h-6 text-rose-500" />
              </div>
              <div>
                <h3 id="modal-title" className={styles.modalTitle}>Supprimer définitivement le compte ?</h3>
                <p className={styles.modalSubtitle}>Cette action est immédiate et irréversible.</p>
              </div>
            </div>

            <div className={styles.modalBody}>
              <p className={styles.modalText}>
                Êtes-vous sûr de vouloir supprimer le compte de <strong className="text-white">@{user.username}</strong> ({user.email}) ?
              </p>

              <div className={styles.modalWarningBox}>
                <p className={styles.modalWarningTitle}>Conséquences immédiates :</p>
                <ul className={styles.modalWarningList}>
                  <li>Suppression irréversible de votre compte et identifiants de connexion</li>
                  <li>Suppression de l’ensemble de vos barathons créés et participations</li>
                  <li>Effacement complet de votre historique de dépenses et statistiques</li>
                  <li>Déconnexion immédiate conformément au RGPD</li>
                </ul>
              </div>

              {deleteError && (
                <div className={styles.modalError}>
                  {deleteError}
                </div>
              )}

              <label className={styles.confirmCheckboxLabel}>
                <input
                  type="checkbox"
                  checked={confirmChecked}
                  onChange={(e) => setConfirmChecked(e.target.checked)}
                  disabled={isDeleting}
                  className={styles.confirmCheckbox}
                />
                <span className={styles.confirmCheckboxText}>
                  Je confirme vouloir supprimer définitivement mon compte PubRush et toutes mes données associées.
                </span>
              </label>
            </div>

            <div className={styles.modalActions}>
              <button
                type="button"
                onClick={() => setShowDeleteModal(false)}
                disabled={isDeleting}
                className={styles.cancelBtn}
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleDeleteAccount}
                disabled={!confirmChecked || isDeleting}
                className={styles.confirmDeleteBtn}
              >
                {isDeleting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Suppression en cours...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    Supprimer définitivement
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Footer */}
      <Footer />
    </>
  );
}
