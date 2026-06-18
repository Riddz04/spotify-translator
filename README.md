# 🎵 Spotify Lyrics Translator

Translate Spotify Web Player lyrics into any language in real time, powered by Claude AI.

## Features

- **Real-time translation** — click "🌐 Translate" next to any song's lyrics
- **Side-by-side view** — original lyrics on the left, translation on the right
- **Auto-translate mode** — automatically translates lyrics whenever a new song loads
- **24+ languages** — English, Hindi, Punjabi, Urdu, Spanish, French, Arabic, and more
- **Spotify-native UI** — blends seamlessly with Spotify's dark theme
- **Private by design** — your API key is stored locally on your device only

## Installation

1. **Download** this folder (or clone the repo)
2. Open Chrome and navigate to `chrome://extensions`
3. Enable **Developer Mode** (toggle in the top-right corner)
4. Click **"Load unpacked"** and select the `spotify-translator` folder
5. The extension icon will appear in your browser toolbar

## Setup

1. Click the extension icon in your toolbar
2. Enter your **Anthropic API key** (get one at [console.anthropic.com](https://console.anthropic.com))
3. Choose your **target language**
4. Optionally enable **Auto-translate** to translate every song automatically
5. Click **Save Settings**

## Usage

1. Go to [open.spotify.com](https://open.spotify.com) and play any song
2. Open the **Lyrics** view (click the mic icon in the Now Playing bar)
3. A **🌐 Translate** button will appear below the lyrics panel
4. Click it — a translated panel slides in alongside the original lyrics
5. When the song changes, the panel automatically clears

## Supported Languages

English, Hindi, Punjabi, Urdu, Spanish, French, Arabic, Bengali, Tamil, Telugu, Marathi, Gujarati, Kannada, German, Japanese, Korean, Portuguese, Italian, Russian, Turkish, Dutch, Polish, Swedish, Indonesian

## Getting an Anthropic API Key

1. Go to [console.anthropic.com](https://console.anthropic.com)
2. Sign up or log in
3. Navigate to **API Keys** in the sidebar
4. Click **Create Key** and copy it
5. Paste it into the extension popup

> Your API key is stored using Chrome's local storage (`chrome.storage.sync`) and is **never** sent anywhere except directly to Anthropic's API.

## Troubleshooting

| Problem | Solution |
|---|---|
| "🌐 Translate" button not showing | Make sure the Lyrics panel is open in Spotify |
| "No lyrics detected" | Some songs don't have lyrics on Spotify Web Player |
| "Add your API key" message | Open the extension popup and save your Anthropic key |
| "Translation failed" | Check your API key is valid and has credits |
| Button appears but nothing happens | Refresh the Spotify tab and try again |

## Notes

- The extension uses **Claude claude-sonnet-4-20250514** — fast, accurate, and great at preserving poetic feel
- API calls are made from the background service worker, so your key is never exposed in page scripts
- Translations are debounced by 1 second to avoid duplicate calls when skipping songs quickly
- The extension only activates on `open.spotify.com` — no other sites

## Privacy

- No data is collected or stored by this extension beyond your local settings
- Lyrics are sent directly to Anthropic's API for translation and are not stored
- Your API key never leaves your device except as an authorization header to `api.anthropic.com`
