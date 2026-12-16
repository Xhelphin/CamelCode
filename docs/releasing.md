# Releasing and in-app updates

CamelCode checks for updates when it starts (and from **Help → Check for Updates…**). If a newer
release exists it asks the user, then downloads the installer, checks its signature, installs it
and restarts. The check reads `latest.json` from the newest published GitHub release:

```
https://github.com/xhelphin/camelcode/releases/latest/download/latest.json
```

An update is installed only if it is signed with the project's private key, whose public half is
built into the app. Users can turn the startup check off in **Settings → Network**; the update
download uses the same TLS settings as the rest of CamelCode.

| Installed from | Updates in place |
|---|---|
| Windows `.exe` (NSIS) or `.msi` | Yes. The installer runs in passive mode and restarts CamelCode. |
| macOS `.dmg` | Yes (the `.app` is replaced). |
| Linux AppImage | Yes. |
| Linux `.deb` / `.rpm` | Yes; the system asks for an administrator password (`pkexec`). |

Versions before the updater (1.0.0) don't check: users install the first updater release by hand.

## One-off setup: the signing key

1. On your own computer, generate a key pair. Choose a password when asked. This works from
   any folder (`npx tauri ...` only works inside the project after `npm install`).

   ```bash
   npx @tauri-apps/cli signer generate -w ~/.tauri/camelcode.key
   ```

   In Windows PowerShell, write the path as `"$HOME\.tauri\camelcode.key"`.

   This writes `~/.tauri/camelcode.key` (private) and `~/.tauri/camelcode.key.pub` (public).
   Keep the private key and its password somewhere safe, such as a password manager: if you
   lose either, installed copies can't be updated any more (users would have to reinstall by
   hand once a new key is in place). Never commit the private key.

2. In the repository on GitHub, under **Settings → Secrets and variables → Actions → New
   repository secret**, add:
   - `TAURI_SIGNING_PRIVATE_KEY`: the whole contents of `camelcode.key`;
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password.

3. Paste the contents of `camelcode.key.pub` into `src-tauri/tauri.conf.json` as
   `plugins.updater.pubkey`, and commit it. The public key is safe to publish.

Until both the secret and the public key are in place, builds work as before but produce no
update files (the workflow prints a warning), and the app never offers an update.

## Making a release

1. Bump the version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`,
   and merge to `main`.
2. Tag the merge and push the tag:

   ```bash
   git tag v1.1.0
   ```

   ```bash
   git push origin v1.1.0
   ```

3. The workflow creates a **draft** release with the installers, their `.sig` signatures and
   `latest.json`. Check it, write the release notes (they are shown in the update prompt), and
   **publish** it. Users are offered the update from then on: draft releases are invisible to
   the check, so nobody gets an update before you publish it.

Don't attach other files called `latest.json`, and keep the newest release a full one:
`releases/latest` skips drafts and pre-releases, so marking a release as a pre-release also keeps
it from being offered.
