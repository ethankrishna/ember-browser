# Ember

A fast, private Mac browser with vertical tabs, built-in ad & tracker blocking, Chrome extensions, and Claude built in.

**[⬇ Download Ember for Mac](https://github.com/ethankrishna/ember-browser/releases/latest/download/Ember.dmg)** (Apple Silicon and Intel, macOS 12+)

---

## Features

- **Vertical tabs** – a tab sidebar that collapses to icons and expands on hover. Drag to reorder, pin tabs, mute sites.
- **Shields** – blocks ads and trackers (EasyList / EasyPrivacy) with a per-page counter and a per-site on/off switch.
- **Google search** – address bar with Google suggestions, history and bookmarks.
- **Chrome extensions** – install from the Chrome Web Store with the normal *Add to Chrome* button, or import the extensions you already have in Chrome.
- **Your Chrome bookmarks** – imported automatically, and new ones are pulled in each time Ember starts.
- **Claude, built in** – a side panel that can see the page you're on:
  - Summarize, explain, translate, or draft a reply in one click
  - Right-click → *Ask Claude*, or *Rewrite with Claude* inside any text box
  - Type `? your question` in the address bar
  - **Agent mode** – Claude can open tabs, click, type and scroll to get things done while you watch (optionally asking before each action)
- **Accounts** – local, password-protected Ember profiles. Each has its own cookies, tabs, bookmarks, extensions and settings.
- **New tab page** – photo of the day or your own wallpaper, Google search, Gmail and Google apps, and editable shortcuts.

## Install

1. Download **[Ember.dmg](https://github.com/ethankrishna/ember-browser/releases/latest/download/Ember.dmg)** and open it.
2. Drag **Ember** into **Applications**.
3. Open Ember. macOS will say it "can't be verified" because it isn't from the App Store. Click **Done**, then go to
   **System Settings → Privacy & Security → Open Anyway**. You only need to do this once.

## Setting up Claude (optional)

Ember's AI features run through [Claude Code](https://claude.com/code) using **your own** Claude subscription (Pro or Max). There's no API key and no extra cost.

1. Install Claude Code from [claude.com/code](https://claude.com/code).
2. Open Terminal, run `claude`, and sign in with your Claude account.
3. In Ember, click **Claude** in the toolbar (or press **⌘J**).

Everything else in Ember works without it.

## Keyboard shortcuts

| Action | Keys |
|---|---|
| New tab / close tab / reopen closed tab | ⌘T / ⌘W / ⇧⌘T |
| Address bar | ⌘L |
| Next / previous tab | ⌃⇥ / ⌃⇧⇥ |
| Toggle sidebar / bookmarks bar | ⇧⌘S / ⇧⌘B |
| Bookmark page | ⌘D |
| Ask Claude / Claude panel | ⌘J / ⇧⌘. |
| Summarize page | ⇧⌘U |
| Find in page | ⌘F |
| Settings | ⌘, |

## Privacy

- Accounts, bookmarks, history and settings are stored only on your Mac (`~/Library/Application Support/Ember`). Passwords are stored as salted scrypt hashes.
- Nothing is sent anywhere except the websites you visit and, when you use the Claude panel, your request to Claude through Claude Code.
- Claude's browser access is limited to the window you're using. Chat mode can only read pages; Agent mode can act, and you can require approval for every action in Settings.

## Building from source

Requires Node.js 20+.

```bash
git clone https://github.com/ethankrishna/ember-browser.git
cd ember-browser
npm install
npm start                       # run in development
npm run dist -- --universal     # build dist/Ember-<version>-universal.dmg
```

### Project layout

```
src/     main process: windows & tabs, accounts, Shields, Claude bridge, extensions
ui/      browser frame (toolbar, vertical tabs, Claude panel) and sign-in screen
pages/   built-in pages: new tab, settings, bookmarks, history, error
build/   app icon and the install note bundled in the DMG
```

Built with [Electron](https://www.electronjs.org/), [electron-chrome-extensions](https://github.com/samuelmaddock/electron-browser-shell), and [Ghostery's adblocker](https://github.com/ghostery/adblocker).

## Known limitations

- The app isn't signed with an Apple Developer ID, so macOS asks you to approve it once (see [Install](#install)).
- Bookmark sync is one-way: Ember imports from your local Chrome profile but doesn't write back.
- Most Chrome extensions work, but some newer Chrome extension APIs aren't supported yet.
- Google occasionally blocks sign-in from browsers other than Chrome.
- No automatic updates yet: download the latest release to update.

## License

[MIT](LICENSE)
