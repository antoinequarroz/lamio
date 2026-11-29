# Lamio pour Mac

Une vraie app Mac (icône dans le Dock, fenêtre à elle) qui ouvre le Lamio en ligne. Elle n'embarque qu'une page d'attente : quand le serveur est mis à jour, l'app l'est aussi. Si le serveur est injoignable, elle le dit et réessaie toute seule. Faite avec [Tauri](https://tauri.app), elle pèse quelques Mo.

Les liens vers Cairn, Metricove ou un site cité dans un message s'ouvrent dans le navigateur.

## Construire l'app

Il faut Xcode, Rust (`rustup`) et Node.

```bash
cd desktop
npm install
npm run build
```

L'app est dans `src-tauri/target/release/bundle/macos/Lamio.app`, et l'image disque à partager dans `src-tauri/target/release/bundle/dmg/`. La première construction prend quelques minutes.

Pour viser un autre serveur que https://lamio.postmelo.ch :

```bash
LAMIO_URL=https://lamio.exemple.ch npm run build
```

## L'app iPhone

Le même code donne l'app iPhone : la page d'attente, puis le Lamio en ligne. Les liens vers les autres outils s'ouvrent dans Safari, et la connexion par le Compte Postmelo reste dans l'app.

Il faut en plus les cibles iOS de Rust et CocoaPods :

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
brew install cocoapods
```

Puis, dans `desktop/` :

```bash
npm install
npm run ios:init                    # une fois : crée le projet Xcode dans src-tauri/gen/apple
npm run ios:dev -- "iPhone 16"      # lance l'app dans le simulateur
```

L'identifiant de l'app iPhone est `ch.postmelo.lamio` (`src-tauri/tauri.ios.conf.json`). Pour l'installer sur un vrai iPhone ou la publier, il faut un compte développeur Apple.

## Appels et notifications

Depuis la version 0.5.0, les apps savent passer un appel et ouvrir ce qu'une notification annonce.

- La première fois qu'un appel démarre, le système demande l'accès à la caméra et au micro. Si tu as refusé, tu le redonnes dans Réglages Système › Confidentialité et sécurité (Appareil photo, Microphone) sur le Mac, et dans Réglages › Apps › Lamio sur l'iPhone.
- Sur le Mac, l'icône du Dock rebondit tant qu'un appel sonne, et une notification « … t'appelle » s'affiche quand Lamio est derrière d'autres fenêtres. Cliquer sur la notification ramène Lamio devant (si la fenêtre était réduite dans le Dock, clique sur son icône) ; l'appel se prend ensuite avec « Accepter » sur sa carte.
- Sur le Mac, une fenêtre réduite ou masquée depuis longtemps sonne quand même : l'app demande au système de ne pas mettre sa page en pause (macOS 14 ou plus récent).
- Sur l'iPhone, le son d'un appel continue quand l'app passe à l'arrière-plan ou que l'écran se verrouille.
- Sur l'iPhone, toucher une notification (un appel qui sonne, un événement qui commence, un mail) ouvre l'app sur la bonne page.

Ces changements sont dans l'app elle-même : il faut la reconstruire et la réinstaller une fois, sur le Mac comme sur l'iPhone. Tout le reste (l'écran d'appel, le calendrier, le design) arrive avec le site, sans rien réinstaller.

Ce qui n'est pas encore là :

- Un appel ne fait pas sonner l'iPhone verrouillé comme un appel téléphonique. Il faut pour ça CallKit et les notifications VoIP d'Apple, c'est une étape suivante. Aujourd'hui l'iPhone affiche une notification, et la toucher ouvre l'appel qui sonne.
- Le partage d'écran depuis l'app Mac peut ne pas être proposé : il dépend de la vue web du système. Il fonctionne dans un navigateur.

Pour essayer dans le simulateur, sans passer par Apple : accepte les notifications au premier lancement, connecte-toi dans l'app, mets-la à l'arrière-plan ou ferme-la, envoie cette notification et touche-la. L'app doit s'ouvrir sur les mails.

```bash
echo '{"aps":{"alert":{"title":"Essai","body":"Touche pour ouvrir les mails"}},"url":"/mail"}' > /tmp/essai.apns
xcrun simctl push booted ch.postmelo.lamio /tmp/essai.apns
```

## À savoir

- L'app n'est pas signée par Apple. Sur ton Mac, celle que tu construis s'ouvre normalement. Sur le Mac de quelqu'un d'autre, il faut un clic droit puis « Ouvrir » la première fois, ou un compte développeur Apple pour la signer.
- Les notifications du Mac (un message, un nouveau mail) passent par le Centre de notifications, et le nombre de non-lus s'affiche sur l'icône du Dock. La première fois, macOS demande l'autorisation (Réglages › Notifications de Lamio).
- Les phrases que le système affiche en demandant la caméra et le micro sont dans `src-tauri/Info.plist` : Tauri reprend ce fichier pour l'app Mac, et aussi pour l'app iPhone. Pour l'iPhone elles sont encore dans `src-tauri/gen/apple/project.yml` et `src-tauri/gen/apple/lamio_iOS/Info.plist`. Les trois doivent dire la même chose.
- Comme l'app Mac n'est pas signée, macOS peut redemander la caméra et le micro après une reconstruction.
- `src-tauri/Entitlements.plist` ne sert que le jour où l'app Mac est signée : il lui garde alors l'accès à la caméra et au micro.
- Ce qu'une notification peut faire ouvrir (une page de Lamio, rien d'autre) est vérifié dans `src-tauri/src/open.rs`, avec ses tests : `cargo test` dans `src-tauri`.
- L'icône se refait avec `npm run icons` à partir de `icon.png`.
