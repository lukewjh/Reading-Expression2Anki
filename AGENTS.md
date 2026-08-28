# Project Guide

## Product scope

This repository contains a dependency-free Chromium Manifest V3 extension that
turns selected browser text into contextual Anki notes. Keep the core workflow
site-agnostic: it must work from the browser selection context menu and must not
depend on Kami-specific APIs or DOM structure.

## Architecture

- `background.js` owns the selection context-menu action and best-effort sentence
  extraction.
- `sidepanel.html`, `sidepanel.css`, and `sidepanel.js` own confirmation UI,
  AI context analysis, duplicate checks, and AnkiConnect calls.
- `utils.js` contains pure helpers and is covered by Node tests.
- The extension talks to AnkiConnect API v6 at `http://127.0.0.1:8765`.
- Contextual language analysis uses MiniMax text chat at
  `https://api.minimaxi.com/v1/chat/completions`. Send only `expression` and
  `sentence`, require fixed JSON, and keep every returned field user-editable.
- Sentence TTS uses MiniMax synchronous HTTP T2A at
  `https://api.minimaxi.com/v1/t2a_v2`, returning non-streaming MP3 as hex.
- Keep the extension runnable through Chrome/Edge “Load unpacked”; do not add a
  build step unless a later requirement clearly needs one.

## Anki note contract

The target note type is discovered by these exact field names:

```text
expression
expression_type
part_of_speech
sentence
sentence_audio
meaning_en
meaning_zh
ielts_structure
grammar_note_en
```

Do not rename or silently omit these fields. `expression_type` must be either
`vocabulary` or `chunk`.

For generated sentence audio:

1. Generate the audio only after the user explicitly enables or requests it.
2. Store the binary in Anki's media collection through AnkiConnect
   `storeMediaFile`.
3. Write the returned media filename to `sentence_audio` as
   `[sound:<filename>]`.
4. Use deterministic, filesystem-safe filenames so identical sentence/voice
   inputs can reuse media without collisions.
5. Never place API keys, data URLs, base64 payloads, or remote URLs in the Anki
   note field.
6. If audio generation fails, preserve the completed text fields and let the user
   retry or explicitly add the note without audio.
7. Current supported models are `speech-2.8-hd` and `speech-2.8-turbo`; keep
   `language_boost` set to `English` for this product.

## Privacy and security

- Card content goes only to the user's local AnkiConnect service unless a feature
  explicitly requires an external provider.
- Context analysis necessarily sends `expression` and `sentence` to MiniMax.
  Make this clear before the user invokes analysis.
- TTS necessarily sends `sentence` to the provider. Make this clear in the UI
  before enabling the feature.
- Render remote and Anki-provided strings with `textContent`, not `innerHTML`.
- Request narrowly scoped extension permissions.
- Never commit provider secrets. User-supplied secrets belong in extension local
  storage only; document that extension storage is not a secure secret vault.

## Development and validation

Run both commands after JavaScript changes:

```powershell
npm run check
npm test
```

When Anki is running, prefer read-only `version`, `deckNames`, `modelNames`,
`modelFieldNames`, and `canAddNotes` calls for integration validation. Do not add
test notes or media to the user's collection without explicit need.

Visually verify the side panel at a narrow browser-panel width after material UI
changes. Protected browser pages and some PDF viewers may provide the selected
text but block surrounding-sentence extraction; keep the manual sentence fallback.

## Filesystem safety

Do not bulk-delete files or directories. Never use `del /s`, `rd /s`,
`rmdir /s`, `Remove-Item -Recurse`, or `rm -rf`. If deletion is required, delete
only one explicitly named file at a time.
