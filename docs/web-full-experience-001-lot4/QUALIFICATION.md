# WEB-FULL-EXPERIENCE-001 — Lot 4

Base : `8b4a3c99bd82e1aa48be6e72878844680d0964df`.

## Périmètre et parité

| Fonction mobile existante | Portage web |
| --- | --- |
| Historique des barathons (`/barathons/my/past`) | Liste complète accessible via « Voir tout » sur le tableau de bord, liens vers le récapitulatif |
| Récapitulatif (`/barathons/{id}`) | État, étapes et bars validés, participants, date et durée réelle si horodatages disponibles |
| Mes dépenses (`/barathons/my/balances`) | Liste des dettes et créances avec accès au détail |
| Dépenses partagées (`GET`, `POST /barathons/{id}/expenses`) | Soldes API, payeur, montant, description et bénéficiaires sélectionnés, répartition égale côté serveur |
| Remboursement déclaré | Suggestions identiques au mobile, confirmation par le débiteur, écriture `is_refund: true` |

Le calcul des soldes reste celui de l'API. Les suggestions de remboursement reprennent l'algorithme mobile, avec un test de parité. L'API existante ne propose pas de modification ni de suppression d'une dépense individuelle ; ces opérations sont vérifiées comme non disponibles. Aucune API financière, migration, permission ou transaction de paiement n'est ajoutée.

## Qualification

- Backend, conditions CI SQLite : 368 réussis, 27 ignorés (PostgreSQL non disponible dans ce profil). Un premier essai local avait exécuté deux tests de migration PostgreSQL avec une URL SQLite imposée, d'où deux échecs de dialecte ; le profil CI a ensuite été rejoué sans PostgreSQL local.
- Mobile : TypeScript OK, 171 tests Node réussis.
- Web : TypeScript et build Next.js 16.4.6 OK, 52 tests Node réussis.
- Chromium : harnais HTTPS/API réelle locale ; données jetables, ressources externes bloquées et ORS simulé. Le scénario lot 4 vérifie le détail, les soldes, l'ajout, le remboursement, les arrondis, l'accès tiers et les opérations non exposées, aux largeurs 320/390/1280 px. Harnais complet réussi (routage, admission, planification, temps réel, navigation, anciens/nouveaux parcours et mesure de quatre sockets).
- Captures : [récapitulatif desktop](captures/lot4-recap-1280.png), [mobile](captures/lot4-recap-390.png), [320 px](captures/lot4-recap-320.png), [mes dépenses mobile](captures/lot4-personal-expenses-390.png).

La recette physique WEB-RECIPE-001 (18/18) est l'acquis de la base. Les parcours automatisés sont rejoués sur ce candidat ; une nouvelle recette physique ne fait pas partie de cette qualification.
