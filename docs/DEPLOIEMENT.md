# Mettre Lamio en ligne sur le VPS

À la fin de ce guide : **https://lamio.postmelo.ch**, avec ton compte d'administrateur, et Cairn et Metricove qui s'ouvrent avec ce compte.

Lamio est en ligne depuis le 17 novembre 2026. Ce guide décrit ce qui a été fait, pour le refaire ou le dépanner.

Lamio a d'abord vécu sur `lamio.antoinequarroz.ch`. Cette adresse renvoie maintenant vers la nouvelle (voir « Ancienne adresse » plus bas).

## 0. Comment c'est branché

- Le Caddy du VPS est le conteneur `antoinequarroz-caddy`. Il tient les ports 80 et 443 et sert tous les sites.
- Son Caddyfile est `~/.config/antoinequarroz-vitrine/runtime/Caddyfile` (pas celui d'un dépôt).
- Les apps rejoignent le réseau Docker `antoinequarroz-vitrine_appnet`, et Caddy les joint par le nom de leur conteneur. Lamio ne publie donc aucun port sur le VPS.

## 1. DNS

Un enregistrement **A** `lamio` vers l'IP du VPS, dans la zone `postmelo.ch` chez Infomaniak (il n'y a pas d'enregistrement générique). Pour vérifier : `dig +short lamio.postmelo.ch`.

## 2. Installer Lamio

```bash
git clone https://github.com/antoinequarroz/lamio ~/lamio
cd ~/lamio
cp .env.example .env && chmod 600 .env
nano .env
```

Rien n'est obligatoire pour démarrer. Pour afficher Cairn et Metricove dans « Modules » :

```env
CAIRN_URL=https://cairn.antoinequarroz.ch
METRICOVE_URL=https://social.antoinequarroz.ch
```

Puis :

```bash
cd deploy
docker compose up -d --build
```

Le conteneur s'appelle `lamio`. Pour vérifier : `docker ps --filter name=lamio` doit le montrer « healthy ».

## 3. Brancher Caddy

Garde d'abord une copie du Caddyfile, puis ajoute ce bloc à la fin :

```caddy
lamio.postmelo.ch {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
		-Server
	}
	# Fichiers joints jusqu'à 25 Mo
	request_body {
		max_size 30MB
	}
	reverse_proxy lamio:3000 {
		# Messages en direct : rien n'est retenu en chemin
		flush_interval -1
	}
}
```

Valide, puis recharge sans redémarrer :

```bash
docker exec antoinequarroz-caddy caddy validate --config /etc/caddy/Caddyfile
docker exec antoinequarroz-caddy caddy reload --config /etc/caddy/Caddyfile
```

Le certificat HTTPS arrive en moins d'une minute. Si la validation échoue, remets la copie.

### Ancienne adresse

Pour que les anciens liens continuent de marcher, `lamio.antoinequarroz.ch` renvoie pour de bon vers la nouvelle adresse, en gardant le chemin. Son enregistrement DNS reste en place, et son bloc dans le Caddyfile devient :

```caddy
lamio.antoinequarroz.ch {
	redir https://lamio.postmelo.ch{uri} permanent
}
```

À savoir après un changement d'adresse :

- Chacun se reconnecte une fois : la session est liée à l'adresse.
- L'app Mac se reconstruit (`cd desktop && npm run build`), car elle n'ouvre dans sa fenêtre que l'adresse choisie à la construction.
- Dans le `.env` de chaque outil branché (Cairn, Metricove, TickUp), `LAMIO_URL` prend la nouvelle adresse. Les secrets ne changent pas.

## 4. Premier lancement

1. Ouvre https://lamio.postmelo.ch **tout de suite** et crée ton compte : la première personne qui arrive devient administratrice.
2. Dans **Réglages**, ajoute les membres.
3. Sur Mac : Safari, Fichier, « Ajouter au Dock ». Sur iPhone : Partager, « Sur l'écran d'accueil ».

## 5. Une seule connexion pour Cairn et Metricove

Cairn et Metricove doivent être à jour (ils ont le bouton « Se connecter avec Lamio » depuis leur version de novembre 2026).

Un secret par outil. Sur le VPS :

```bash
openssl rand -base64 32   # une fois pour Cairn
openssl rand -base64 32   # une fois pour Metricove
```

Dans `~/lamio/.env` :

```env
CAIRN_URL=https://cairn.antoinequarroz.ch
CAIRN_SSO_SECRET=<le secret de Cairn>
METRICOVE_URL=https://social.antoinequarroz.ch
METRICOVE_SSO_SECRET=<le secret de Metricove>
```

Dans `~/cairn/.env` :

```env
LAMIO_URL=https://lamio.postmelo.ch
LAMIO_SSO_SECRET=<le secret de Cairn>
```

Dans `~/metricove/.env` :

```env
LAMIO_URL=https://lamio.postmelo.ch
LAMIO_SSO_SECRET=<le secret de Metricove>
```

Relance les trois (`docker compose up -d` dans le dossier `deploy` de chacun).

Ensuite, dans Lamio, « Modules » ouvre Cairn et Metricove sans mot de passe. Les administrateurs y entrent toujours. Pour un membre, c'est le bouton **Accès** de chaque module qui décide. Le mot de passe de chaque outil continue de marcher.

À savoir : Cairn et Metricove n'ont qu'un seul espace. Une personne à qui tu ouvres Cairn voit donc toutes tes notes (le coffre reste fermé par son mot de passe maître).

## Brancher Lamio sur le Compte Postmelo

Le Compte Postmelo (dépôt `postmelo-compte`, en ligne sur `https://compte.postmelo.ch`) est le compte unique de la suite.
Une fois branché, la page de connexion de Lamio propose « Continuer avec mon Compte Postmelo ». Le mot de passe Lamio reste là en secours.

Un secret, créé sur le VPS avec `openssl rand -base64 32`, à mettre des deux côtés.

Dans `~/compte/.env` :

```env
LAMIO_URL=https://lamio.postmelo.ch
LAMIO_CLIENT_SECRET=<le secret>
```

Dans `~/lamio/.env` :

```env
COMPTE_URL=https://compte.postmelo.ch
COMPTE_CLIENT_SECRET=<le même secret>
APP_URL=https://lamio.postmelo.ch
```

Relance les deux, le compte d'abord (`docker compose up -d` dans `~/compte/deploy`, puis `docker compose up -d --build` dans `~/lamio/deploy`).

À savoir :

- La personne est retrouvée par son identifiant (les comptes repris de Lamio ont gardé le leur), sinon par son e-mail. Une personne inconnue de Lamio y est créée à sa première connexion, sans mot de passe Lamio.
- Le nom et le rôle (admin ou membre) suivent ceux du Compte Postmelo à chaque connexion.
- « Se déconnecter » ferme aussi la session du Compte Postmelo.
- Retour en arrière : vide les trois lignes de `~/lamio/.env` et relance Lamio. Tout redevient comme avant.
- L'app Mac doit être reconstruite une fois (`desktop/`), pour que la connexion par le Compte Postmelo reste dans sa fenêtre. En attendant, le mot de passe Lamio y fonctionne toujours.

## Un canal par projet TickUp

TickUp envoie ses événements à Lamio, qui les publie dans un canal par projet (`#projet-<nom>`, ouvert au premier message). Un jeton partagé, sur le VPS :

```bash
openssl rand -base64 32
```

Dans `~/lamio/.env` :

```env
TICKUP_WEBHOOK_TOKEN=<le jeton>
```

Dans `~/tickup/.env` :

```env
SUITE_WEBHOOK_URL=https://<adresse de Lamio>/api/hooks/tickup
SUITE_WEBHOOK_TOKEN=<le même jeton>
```

Si TickUp et Lamio sont sur le même réseau Docker (`appnet`), `SUITE_WEBHOOK_URL=http://lamio:3000/api/hooks/tickup` évite de repasser par Caddy.

Relance Lamio puis TickUp (`docker compose up -d --build` dans chaque `deploy`), et clique **Synchroniser les projets** dans TickUp, page Suite : les canaux des projets actifs s'ouvrent d'un coup et TickUp affiche la réponse de Lamio. Si Lamio est éteint, TickUp continue sans lui ; les événements de ce moment-là sont perdus. Retour en arrière : vide `SUITE_WEBHOOK_URL` dans TickUp et relance-le.


## Les tableaux de StickUp dans #tableaux

StickUp envoie ses événements à Lamio, qui les publie dans `#tableaux` (ouvert au premier message par le compte « StickUp »). Un jeton partagé : `openssl rand -base64 32`.

Dans le `.env` de Lamio : `STICKUP_WEBHOOK_TOKEN=<le jeton>`. Dans `~/stickup/.env` :

```sh
SUITE_WEBHOOK_URL=https://<adresse de Lamio>/api/hooks/stickup
SUITE_WEBHOOK_TOKEN=<le même jeton>
```

Relance Lamio puis StickUp, et crée un tableau : il s'annonce dans `#tableaux`. Si Lamio est éteint, StickUp continue sans lui. Retour en arrière : vide `SUITE_WEBHOOK_URL` dans StickUp.
## 6. Sauvegardes

```bash
~/lamio/deploy/backup.sh                 # écrit dans ~/lamio-backups, garde les 14 dernières
```

Chaque nuit à 3 h 15, avec cron (`crontab -e`) :

```cron
15 3 * * * $HOME/lamio/deploy/backup.sh >> $HOME/lamio-backups.log 2>&1
```

Copie ensuite ce dossier **hors du VPS**. L'archive contient la base (`backup.db` : comptes, conversations, messages) et les fichiers joints.

Pour restaurer : arrête Lamio, décompresse l'archive dans le volume `app-data` en renommant `backup.db` en `app.db`, relance.

## 7. Mettre à jour

```bash
cd ~/lamio && git pull
cd deploy && docker compose up -d --build
```

Les données sont dans le volume Docker `app-data`, elles ne bougent pas.

## Calendrier et appels

Le calendrier et les appels viennent d'Alfred : Alfred garde les événements, les rendez-vous et le moteur de visio ; Lamio les affiche dans ses propres écrans et ne garde aucun événement. Il n'y a pas de nouveau réglage : `ALFRED_URL` et `ALFRED_API_TOKEN` suffisent (voir `.env.example`).

- **Calendrier** : avec un jeton `alf_…` on voit l'agenda, avec un jeton `alfw_…` on crée et modifie les événements depuis Lamio. Qui voit l'onglet : les admins, et les membres cochés dans Modules › Alfred › Accès.
- **Appels** : il faut un jeton `alfw_…` et la visio activée dans Alfred. Les conversations ont alors leurs boutons d'appel. L'écran d'appel est celui de Lamio : le navigateur parle directement au serveur de visio d'Alfred (LiveKit), dont l'adresse publique doit donc être joignable depuis les appareils. `ALFRED_EMBED_ORIGINS` n'est plus nécessaire côté Alfred.
- **Rappels** avant un événement : rien à régler. Chacun choisit son délai avec la cloche de l'onglet Calendrier.
- **Sur l'iPhone**, un appel qui sonne et un rappel arrivent en notification avec les réglages APNs des mails (plus haut). Sans eux, ils ne s'affichent que dans l'app ouverte.

Deux réglages d'Alfred comptent pour les appels :

- **Le nombre de places.** Dans Alfred, Visio › « Participants au plus par visio » (2 à 8, 4 par défaut). Alfred garde une place pour l'hôte de la salle, et un appel de Lamio n'a pas d'hôte : un appel tient donc une personne de moins que ce réglage, soit 3 personnes par défaut et 7 au plus. Quand un appel est plein, Lamio le dit à la personne qui veut entrer.
- **La limite d'entrées.** Alfred compte les entrées dans ses salles par adresse (20 en 10 minutes), et toutes les entrées de Lamio viennent du serveur de Lamio. Une équipe qui enchaîne beaucoup d'appels peut la toucher : Lamio affiche alors « Trop d'entrées dans des appels en peu de temps ».

Les apps Mac et iPhone ouvrent le site : l'écran d'appel, le calendrier et les rappels arrivent donc avec une mise à jour du serveur. La version 0.5.0 des apps apporte ce qui ne peut pas venir du site (l'accès à la caméra et au micro, le son qui continue à l'arrière-plan, ouvrir la bonne page depuis une notification, une fenêtre masquée qui sonne quand même) : il faut la reconstruire et la réinstaller une fois, voir `desktop/README.md`.

## Mails (onglet Mails, en cours)

Lamio peut se brancher sur la boîte mail de chacun (Infomaniak par défaut, ou tout serveur IMAP/SMTP), dans Réglages › Mails. Le mot de passe de la boîte est chiffré dans la base avec une clé qui reste dans le `.env`.

Dans `~/lamio/.env` (faire d'abord une copie : `cp .env .env.bak-$(date +%F)`) :

```env
MAIL_SECRET=<openssl rand -base64 32>
```

Puis `cd ~/lamio/deploy && docker compose up -d --build`. Sans `MAIL_SECRET`, la section Mails affiche « pas encore activé » et rien d'autre ne change.

- Ne change plus cette clé ensuite : les boîtes déjà branchées devraient être rebranchées (le mot de passe ne se déchiffre plus).
- La sauvegarde de 3h15 contient la copie locale des mails (en-têtes et aperçus) et le mot de passe chiffré, jamais la clé.
- Lamio refuse les serveurs du réseau privé (localhost, réseau Docker) et n'accepte que les ports 993/143 (IMAP) et 465/587 (SMTP).

### Notifications push sur l'iPhone (facultatif)

Pour qu'un nouveau mail arrive sur l'iPhone même app fermée, Lamio passe par les serveurs d'Apple (APNs). Il faut une clé du compte développeur Apple (Certificates, Identifiers & Profiles › Keys, case « Apple Push Notifications service »), téléchargée en `.p8`. Dans `~/lamio/.env` :

```env
APNS_KEY_FILE=/data/apns.p8      # ou APNS_KEY= le contenu du .p8, retours à la ligne en \n
APNS_KEY_ID=<identifiant de la clé, 10 caractères>
APNS_TEAM_ID=<identifiant de l'équipe Apple>
APNS_TOPIC=<identifiant de l'app iPhone, son bundle id>
APNS_SANDBOX=true                 # seulement pour une app lancée depuis Xcode, pas TestFlight
```

Sans ces réglages, rien n'est envoyé et rien d'autre ne change. L'app iPhone s'inscrit d'elle-même (`POST /api/push/devices`) ; un appareil qu'Apple refuse est oublié. Le choix « Tous les mails / Contacts connus / Aucun » de Réglages › Mails vaut aussi pour l'iPhone.

### Faire d'un mail un ticket TickUp (facultatif)

Le bouton « Créer un ticket TickUp » (touche T) écrit dans TickUp avec la clé d'un agent. Dans TickUp, Réglages › Agents IA › « Créer la clé », avec le nom « Lamio ». Puis, dans `~/lamio/.env`, à côté de `TICKUP_URL` :

```env
TICKUP_TOKEN=tku_…
```

Sans cette clé, la fenêtre explique comment la brancher et rien d'autre ne change. Les tickets portent le nom « Lamio » dans TickUp ; la clé se révoque depuis TickUp. « Partager dans Lamio » (touche L) n'a besoin d'aucun réglage.

### Aide IA dans les mails (facultatif)

Le bouton « Aide IA » (étincelles) d'un mail résume la conversation, repère ce qu'elle demande (rendez-vous à ajouter au calendrier d'Alfred, tâche ou montant à mettre dans TickUp) et rédige une réponse dans ton ton, appris sur tes derniers mails envoyés. Le brouillon s'ouvre dans la fenêtre de rédaction : rien ne part sans toi.

Lamio passe par l'API d'Anthropic (Claude). Crée une clé sur console.anthropic.com (Settings › API keys), puis dans `~/lamio/.env` :

```env
ANTHROPIC_API_KEY=sk-ant-…
```

et reconstruis. Ne colle jamais cette clé dans une discussion. Sans clé, le bouton n'apparaît pas ; `MAIL_AI=off` l'éteint aussi avec une clé.

Les mails ne partent chez Anthropic que quand tu appuies sur le bouton. Un résumé est gardé dans Lamio tant que la conversation ne change pas, donc le rouvrir ne coûte rien. Compter quelques centimes par résumé ou brouillon.
