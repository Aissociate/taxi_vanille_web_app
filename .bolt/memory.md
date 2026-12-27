# Project memory

## Product intent & audience

- Application de gestion de transport (courses, lignes, arrêts), avec un module « Contrôle départs GPS » vérifiant les départs de véhicules sur 30 jours de positions GPS (~6 469 courses).
- Utilisateurs francophones, plutôt non techniques (explications vulgarisées : index décrits comme « répertoires internes »).

## Brand personality & voice

- Communication en français, ton simple et rassurant, vulgarisation des notions techniques.

## Visual design & UX direction

- Page dédiée « Contrôle départs GPS »; attente : chargement rapide, sans délai dépassé sur les calculs sur 30 jours.

## Decisions, constraints & rationale

- Stack : Vite + React, avec base de données relationnelle (migrations suivies dans le projet).
- Index ajoutés sur les tables positions GPS et arrêts de ligne pour corriger un timeout (« délai dépassé ») sur le contrôle GPS des départs ; calcul 30 jours maintenant en fraction de seconde. Migration déjà enregistrée/appliquée.
- Contrainte environnement : pas d'accès Git (ni pull ni push) ; synchronisation GitHub impossible depuis Bolt — à faire depuis une machine locale. Sauvegarde via l'historique de versions Bolt (icône horloge).

## Open questions & assumptions

- On suppose que le périmètre du contrôle GPS (fenêtre glissante de 30 jours) reste adéquat si le volume de courses augmente.
- La sync GitHub réelle reste à faire côté utilisateur ; état exact du dépôt distant inconnu ici.