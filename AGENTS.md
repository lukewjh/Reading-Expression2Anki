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
  `https://api.minimaxi.com/v1/chat/completions` with `MiniMax-M2.7`. Send only
  `expression` and `sentence`, require fixed JSON, and keep every returned field
  user-editable.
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

AI analysis must return exactly the following six values for the current
sentence context; it must not expand into unrelated dictionary senses:

```text
expression_type
part_of_speech
meaning_en
meaning_zh
ielts_structure
grammar_note_en
```

`ielts_structure` may be empty when the sentence has no genuinely useful
IELTS-tested structure. All other AI-generated fields are required and remain
editable before submission.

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

## Anki write and sync workflow

Keep the successful write path in this order:

1. If audio is enabled, generate it and call `storeMediaFile`.
2. Put the returned filename into `sentence_audio` using Anki sound markup.
3. Call `addNote` and require a returned note ID before reporting success.
4. Only after the local note is complete, optionally call AnkiConnect `sync`.

The “sync after add” preference defaults to enabled and is persisted in
`chrome.storage.local`. It synchronizes through Anki Desktop; the extension does
not write directly to AnkiWeb.

Treat local note creation and AnkiWeb synchronization as separate outcomes:

- A sync failure must never be reported as an add failure or trigger another
  `addNote`; the note already exists locally.
- Preserve a manual retry action for ordinary sync errors.
- Anki sync statuses `2`, `3`, and `4` require a one-way/full sync. Never choose
  upload or download automatically because either direction can overwrite user
  data. Explain that the user must complete the choice in Anki Desktop, then let
  them retry.
- Mobile Anki clients still need to sync to download the new note.
- Duplicate detection is advisory: show matching notes and require an explicit
  “still add” action before passing `allowDuplicate: true`.

## Privacy and security

- Note creation and media storage go first to the user's local AnkiConnect
  service. When “sync after add” is enabled, Anki Desktop subsequently sends the
  collection and enabled media to the user's AnkiWeb account.
- Context analysis necessarily sends `expression` and `sentence` to MiniMax.
  Make this clear before the user invokes analysis.
- TTS necessarily sends `sentence` to the provider. Make this clear in the UI
  before enabling the feature.
- Render remote and Anki-provided strings with `textContent`, not `innerHTML`.
- Request narrowly scoped extension permissions.
- Never commit provider secrets. User-supplied secrets belong in extension local
  storage only; document that extension storage is not a secure secret vault.
- Never log, display in error messages, or place the MiniMax key in Anki fields.

## Development and validation

Run both commands after JavaScript changes:

```powershell
npm run check
npm test
```

When Anki is running, prefer read-only `version`, `deckNames`, `modelNames`,
`modelFieldNames`, and `canAddNotes` calls for integration validation. Do not add
test notes or media to the user's collection, invoke `sync`, or initiate a
one-way sync without explicit user authorization.

Visually verify the side panel at a narrow browser-panel width after material UI
changes. Protected browser pages and some PDF viewers may provide the selected
text but block surrounding-sentence extraction; keep the manual sentence fallback.

Keep `manifest.json` and `package.json` versions identical. Increment the patch
version for fixes and the minor version for new user-facing capabilities. Update
`README.md` whenever setup, data flow, required fields, or user-visible behavior
changes.

## Filesystem safety

Do not bulk-delete files or directories. Never use `del /s`, `rd /s`,
`rmdir /s`, `Remove-Item -Recurse`, or `rm -rf`. If deletion is required, delete
only one explicitly named file at a time.
