"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Footer from "@/components/Footer";
import { PublicForm } from "@/components/Brand";
import { Rushy } from "@/components/Rushy";
import { Mail, Lock, ShieldAlert, User, Sparkles, Eye, EyeOff } from "lucide-react";
import { api } from "../admin/api";
import { WebApiError } from "@/lib/webSession";
import styles from "./login.module.css";

export default function LoginRegister() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"login" | "register">("login");
  
  // Login Form States
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  
  // Register Form States
  const [regUsername, setRegUsername] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [betaRequired, setBetaRequired] = useState(false);
  const [betaCode, setBetaCode] = useState("");
  const [showRegPassword, setShowRegPassword] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Check if already logged in and redirect accordingly
  useEffect(() => {
    let active = true;
    api.getMe().then(user => {
      if (active && !user.is_guest) router.replace("/app");
    }).catch(() => { /* Guests and signed-out users can use the form. */ });
    return () => { active = false; };
  }, [router]);

  useEffect(() => {
    if (activeTab !== "register") return;
    let active = true;
    api.registrationPolicy().then(policy => {
      if (active) setBetaRequired(policy.beta_invite_only);
    }).catch(() => { /* Registration will report when an invitation is required. */ });
    return () => { active = false; };
  }, [activeTab]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      await api.login(loginEmail, loginPassword);
      router.replace("/app");
    } catch (err) {
      setLoading(false);
      setError(err instanceof Error ? err.message : "Erreur de connexion. Veuillez vérifier vos identifiants.");
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      // 1. Register account
      await api.register(regUsername, regEmail, regPassword, betaCode.trim() || undefined);
      setBetaCode("");
      
      // 2. Auto-login after registration
      await api.login(regEmail, regPassword);
      
      router.replace("/app");
    } catch (err) {
      setLoading(false);
      if (err instanceof WebApiError && err.status === 403) {
        setBetaRequired(true);
        setError("Un code d’invitation bêta valide est nécessaire.");
      } else {
        setError(err instanceof Error ? err.message : "Erreur lors de l'inscription.");
      }
    }
  };

  return (
    <PublicForm login footer={<Footer />}>
      <div className="mb-5 flex items-center gap-3">
        <Rushy state={activeTab === "login" ? "hero" : "invite"} size={58} animate="float" priority />
        <div>
          <p className="pr-kicker">Espace personnel</p>
          <h1 className="pr-title mt-0.5">{activeTab === "login" ? "Connexion" : "Inscription"}</h1>
        </div>
      </div>
          {/* Tabs header */}
          <div className={styles.tabs}>
            <button
              onClick={() => {
                setActiveTab("login");
                setError(null);
              }}
              aria-pressed={activeTab === "login"}
              disabled={loading}
              className={`${styles.tabBtn} ${
                activeTab === "login" 
                  ? styles.tabBtnActive 
                  : styles.tabBtnInactive
              }`}
            >
              Se connecter
            </button>
            <button
              onClick={() => {
                setActiveTab("register");
                setError(null);
              }}
              aria-pressed={activeTab === "register"}
              disabled={loading}
              className={`${styles.tabBtn} ${
                activeTab === "register" 
                  ? styles.tabBtnActive 
                  : styles.tabBtnInactive
              }`}
            >
              Créer un compte
            </button>
          </div>

          {error && (
            <div role="alert" className={styles.errorCard}>
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {activeTab === "login" ? (
            /* ========================================================================= */
            /* LOGIN FORM */
            /* ========================================================================= */
            <form onSubmit={handleLogin} className={styles.form}>
              <div>
                <label htmlFor="email" className={styles.label}>
                  <Mail className="w-3.5 h-3.5" /> Adresse email
                </label>
                <input
                  type="email"
                  id="email"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="nom@email.com"
                  className="pr-field"
                />
              </div>

              <div>
                <label htmlFor="password" className={styles.label}>
                  <Lock className="w-3.5 h-3.5" /> Mot de passe
                </label>
                <div className={styles.passwordWrapper}>
                  <input
                    type={showLoginPassword ? "text" : "password"}
                    id="password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="pr-field pr-12"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    className={styles.eyeBtn}
                    aria-label={showLoginPassword ? "Masquer le mot de passe" : "Afficher le mot de passe"}
                  >
                    {showLoginPassword ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="pr-button pr-primary w-full"
              >
                {loading ? (
                  <span className={styles.spinner} />
                ) : (
                  <>
                    <Lock className="w-4 h-4" />
                    Se connecter
                  </>
                )}
              </button>
            </form>
          ) : (
            /* ========================================================================= */
            /* REGISTER FORM */
            /* ========================================================================= */
            <form onSubmit={handleRegister} className={styles.form}>
              <div>
                <label htmlFor="regUsername" className={styles.label}>
                  <User className="w-3.5 h-3.5" /> Nom d’utilisateur
                </label>
                <input
                  type="text"
                  id="regUsername"
                  required
                  minLength={3}
                  value={regUsername}
                  onChange={(e) => setRegUsername(e.target.value)}
                  placeholder="ex: barathon_fan"
                  className="pr-field"
                />
              </div>

              <div>
                <label htmlFor="regEmail" className={styles.label}>
                  <Mail className="w-3.5 h-3.5" /> Adresse email
                </label>
                <input
                  type="email"
                  id="regEmail"
                  required
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="ex: moncompte@email.com"
                  className="pr-field"
                />
              </div>

              <div>
                <label htmlFor="regPassword" className={styles.label}>
                  <Lock className="w-3.5 h-3.5" /> Mot de passe
                </label>
                <div className={styles.passwordWrapper}>
                  <input
                    type={showRegPassword ? "text" : "password"}
                    id="regPassword"
                    required
                    minLength={6}
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="pr-field pr-12"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegPassword((prev) => !prev)}
                    className={styles.eyeBtn}
                    aria-label={showRegPassword ? "Masquer le mot de passe" : "Afficher le mot de passe"}
                  >
                    {showRegPassword ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {betaRequired && (
                <div>
                  <label htmlFor="betaInviteCode" className={styles.label}>Code d’invitation bêta</label>
                  <input id="betaInviteCode" type="text" required autoComplete="off" spellCheck={false}
                    value={betaCode} onChange={(e) => setBetaCode(e.target.value)} className="pr-field" />
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="pr-button pr-primary w-full"
              >
                {loading ? (
                  <span className={styles.spinner} />
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    Créer mon compte
                  </>
                )}
              </button>
            </form>
          )}
    </PublicForm>
  );
}
