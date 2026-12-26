# Installing Motion

## From the Chrome Web Store

[Add Motion to Chrome](https://chromewebstore.google.com/detail/motion-%E2%80%94-from-coursework/nkdafdggkpoeeciomcogcdfdggfkaagh).
Chrome keeps it up to date. A new version appears there only after it is uploaded
and reviewed, so the store can be behind; on 25 December 2026 it had 0.1.2. To run a newer one first, use a
GitHub release.

## From a release

1. Download the extension ZIP. Use either
   - the [latest versioned release](https://github.com/alexou8/motion/releases/latest),
     which never changes once published, or
   - the [latest main build](https://github.com/alexou8/motion/releases/download/main-build/motion-extension-latest.zip),
     a prerelease refreshed after every passing `main` build.
2. Unzip it.
3. Open `chrome://extensions` and turn on **Developer mode**.
4. Choose **Load unpacked** and select the unzipped folder.
5. Open a supported Brightspace course page and click the Motion toolbar icon.
   Start or Continue in the popup opens the side panel. Clicking the icon alone
   does not create a tab group.

Both releases include SHA-256 checksums. See [releases.md](releases.md) to
verify them. Open pull requests have their own builds in GitHub Actions.

## From a checkout

```bash
npm run dist     # build and package
```

That writes `motion-extension-<version>.zip`. Unzip it and load the folder as
above, or load `dist/` directly.

## Updating an unpacked build

Replace the files, click **Reload** on Motion's card in `chrome://extensions`,
then refresh any open course pages. Reopening the panel alone can leave the old
worker and content scripts running beside the new interface. Chrome documents
this in its [reload guidance](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world).

## Requirements

| Feature | Needs |
| --- | --- |
| Everything except the rows below | Chrome 116 or newer |
| Searching inside PDF files | Chromium 125 or newer |
| Drafting on your device | A Chrome build and computer where Chrome's built-in on-device model is available |
| Drafting with a cloud provider | Your own OpenAI or Anthropic API key, that provider's permission prompt, and accepting the disclosure in Settings |

You need one of the two drafting options, not both. Reading deadlines, building
checklists, notes and file search need neither. Motion says so when no model is
available.

## Remembering an API key

Keys last for the browser session by default. To enter a key once, install the
optional [keychain companion](keychain-companion.md) and choose **Remember key
securely on this device** in Settings. The companion is a small local program
that keeps the key in your operating system's credential vault and has no
server. It is tested against macOS Keychain. Windows Credential Manager and
Linux Secret Service support is implemented, but not verified against live vaults.
**Forget key** removes the remembered key and the session copy.
