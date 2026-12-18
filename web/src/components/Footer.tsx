import React from "react";
import Link from "next/link";
import { Brand } from "./Brand";
import styles from "./Footer.module.css";

export default function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.container}>
        <Brand compact />

        <p className={styles.warning}>
          © {new Date().getFullYear()} PubRush • 12 Rue de la Soif, 31000 Toulouse. Tous droits réservés.
          <br />
          <span className={styles.alcoholWarning}>
            L’abus d’alcool est dangereux pour la santé, à consommer avec modération.
          </span>
        </p>

        <div className={styles.links}>
          <Link href="/cgu" className={styles.link}>CGU</Link>
          <Link href="/privacy" className={styles.link}>Confidentialité</Link>
          <Link href="/legal" className={styles.link}>Mentions légales</Link>
          <Link href="/delete-account" className={styles.link}>Supprimer mon compte</Link>
        </div>
      </div>
    </footer>
  );
}
