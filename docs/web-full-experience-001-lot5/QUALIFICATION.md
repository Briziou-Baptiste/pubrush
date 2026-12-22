# WEB-FULL-EXPERIENCE-001 — Lot 5

Base déployée indiquée par le propriétaire `b4835880a1be1d8a9f8edb7cd11fa0d5c3c165c9`. Les 18 contrôles de WEB-RECIPE-001 et les 10 contrôles physiques du lot 4 constituent les acquis de la base.

## Navigation

Les actions principales occupent les deux premières lignes du menu mobile. La navigation secondaire est séparée visuellement, avec Administration conditionnée par la session administrateur vérifiée. Le sélecteur JOUR/MOIS/AN peut passer à la ligne dans son en-tête.

| Largeur | Avant | Après |
| --- | --- | --- |
| 320 px | [Vitrine](captures/pubrush-menu-before-320.png) | [Vitrine](captures/pubrush-menu-after-320.png) |
| 375 px | [Vitrine](captures/pubrush-menu-before-375.png) | [Vitrine](captures/pubrush-menu-after-375.png) |
| 390 px | [Vitrine](captures/pubrush-menu-before-390.png) | [Vitrine](captures/pubrush-menu-after-390.png) |
| 1280 px | [Vitrine](captures/pubrush-menu-before-1280.png) | [Vitrine](captures/pubrush-menu-after-1280.png) |

[Administration à 320 px](captures/pubrush-admin-320.png). Les captures avant proviennent du build local du lot 4, dont les sources web sont identiques à la base. Les captures après proviennent du harnais Chromium en HTTPS avec API locale jetable.

## PWA

- Manifest et icônes PNG 192/512 px, icône Apple 180 px, mode standalone.
- [Action Installer](captures/pubrush-pwa-install-390.png), [instructions iOS émulées](captures/pubrush-pwa-ios-390.png), [navigation hors connexion](captures/pubrush-pwa-offline-390.png).
- Service worker réseau seul, sans Cache Storage, réponse de secours statique sans données privées, mises à jour différées jusqu’à la fermeture des fenêtres contrôlées.
- Le navigateur impose ses limites GPS et de suspension en arrière-plan. Les instructions et les limitations sont détaillées dans [web/README.md](../../web/README.md).

## Qualification locale

- Backend, profil local SQLite : 368 réussis et 27 ignorés (tests PostgreSQL ou dépendances spécifiques indisponibles).
- Mobile : TypeScript OK.
- Web : TypeScript, build Next.js 16.4.6 et 53 tests Node OK.
- Harnais Chromium complet : PWA, routage ORS simulé, admissions, planification, barathon actif, navigation membre et administration, historique et dépenses. Les cases bénéficiaires et le bouton de sélection globale sont vérifiés pendant une écriture réelle différée.
- La CI Chromium obligatoire exécute le même harnais, dont le scénario de dépenses du lot 4 et les nouveaux contrôles PWA. Les captures de dépenses sont incluses dans les artefacts CI.

Une installation réelle depuis Safari iOS et Chrome Android nécessite une recette physique sur appareils. Le contrôle Chromium valide le manifest, l'activation du service worker, les instructions iOS émulées, la non-persistance via Cache Storage et le retour en ligne. Les recettes physiques précédentes restent les acquis de la base.
