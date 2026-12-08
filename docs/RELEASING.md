# Publier une version

Un tag `vX.Y.Z` lance `.github/workflows/release.yml` :

| Job | Runner | Produit |
|---|---|---|
| `prepare` | `ubuntu-latest` | vérifie que le tag = la version de `tauri.conf.json`, crée la Release en brouillon |
| `build (macos)` | `macos-latest` | `Orbit_X.Y.Z_universal.dmg` (Apple Silicon + Intel), signé ad hoc, non notarisé |
| `build (windows)` | `windows-latest` | `Orbit_X.Y.Z_x64-setup.exe` (NSIS) |
| `build (linux)` | `hepaistos` | `.AppImage` et `.deb` |
| `publish` | `ubuntu-latest` | vérifie que `latest.json` liste les 4 plateformes, publie la Release |
| `homebrew` | `ubuntu-latest` | met à jour `Casks/orbit.rb` dans `pepito2t/homebrew-tap` |
| `readme-screens` | `ubuntu-latest` | refait les captures du README (`pnpm screenshots`) et les envoie sur la release `readme-assets` |

La Release reste en brouillon pendant les builds : `releases/latest` (que lisent l'updater et les utilisateurs) pointe sur la version précédente tant que tout n'est pas en ligne.

## Sortir une version

```bash
scripts/set-version.sh 0.2.0     # Cargo.toml, apps/desktop/package.json, tauri.conf.json, Cargo.lock
git commit -am "chore: release 0.2.0"
git push origin main
git tag v0.2.0
git push origin v0.2.0
```

Relancer une version existante : Actions → Release → Run workflow, `tag` = `v0.2.0`. Si `publish` signale une plateforme absente de `latest.json` (deux builds finis au même instant), relancer le job de build concerné puis `publish`.

## Une seule fois

1. Clé de signature des mises à jour (garder la clé privée et son mot de passe hors du dépôt, dans un gestionnaire de mots de passe) :

   ```bash
   pnpm tauri signer generate -w ~/.tauri/orbit.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY -R pepito2t/orbit < ~/.tauri/orbit.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD -R pepito2t/orbit   # colle le mot de passe choisi
   ```

2. Clé publique : remplacer `REPLACE_WITH_THE_UPDATER_PUBLIC_KEY` dans `apps/desktop/src-tauri/tauri.conf.json` (`plugins.updater.pubkey`) par le contenu de `~/.tauri/orbit.key.pub`, puis committer, avant le premier tag. Tant que la valeur de remplacement reste, l'app ne cherche aucune mise à jour (et la signature du build risque d'échouer).

3. Jeton pour le tap Homebrew : sur GitHub, Settings → Developer settings → Fine-grained tokens → Generate new token, dépôt `pepito2t/homebrew-tap` seulement, permission *Contents : Read and write*. Puis :

   ```bash
   gh secret set HOMEBREW_TAP_TOKEN -R pepito2t/orbit   # colle le jeton
   ```

4. Le runner `hepaistos` doit rester réservé à ce dépôt. Aucun workflow ne se déclenche sur `pull_request` : une PR d'un fork ne peut pas y exécuter de code.

## Mises à jour

- **Dans l'app** : quelques secondes après le lancement, Orbit lit `https://github.com/pepito2t/orbit/releases/latest/download/latest.json`. Une nouvelle version s'annonce par une notification « Mettre à jour » / « Ignorer » (ignorée : plus proposée au lancement pour cette version). Réglages › À propos › « Rechercher des mises à jour » vérifie à la demande. Rien en mode dev.
- **Homebrew** (macOS) :

  ```bash
  brew install --cask pepito2t/tap/orbit
  brew upgrade --cask orbit   # le cask déclare auto_updates : un simple `brew upgrade` le saute
  ```

- **Build local** : `createUpdaterArtifacts` exige la clé privée. Sans elle :

  ```bash
  pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'
  ```

## macOS sans notarisation

Pas de compte Apple Developer : l'app est signée ad hoc (`signingIdentity: "-"`). Le cask retire l'attribut de quarantaine après installation. Avec le `.dmg` téléchargé à la main, macOS refuse d'ouvrir l'app ; `xattr -dr com.apple.quarantine /Applications/Orbit.app` la débloque.
