# Changelog

All notable changes to uni-pdf. Versions follow [semantic versioning](https://semver.org).

## [Unreleased]

### Added
- **Ask AI** (optional, bring your own API key): a new tab in the notes panel (`I`) to chat with the whole lecture.
  - Works with **Claude** or **Gemini** (both read the slides themselves, including diagrams, or only their text) or any **OpenAI-compatible** service (OpenAI, OpenRouter, Ollama on your computer). For Gemini, the setup lists the models your key can use.
  - Answers cite the slides: click `p. 4` to jump to the page with the cited words highlighted.
  - **Save** any answer to a page's notes, the lecture notes, or as the note of the passage you asked about. Undo is one click away.
  - **AI flashcards:** ask for cards, check and edit them, and save them. Each card highlights its quote on the slide and joins Study mode with its own question on the front.
  - Quick actions: explain this page, summarize the lecture, flashcards for this page, quiz me, what matters for the exam, and answers for the pages you marked ❓.
  - Ask about selected text (✨ in the selection toolbar) or about any highlight, box or drawing (*Ask AI* on its card; boxes and drawings are sent as a picture).
  - Chats are saved per lecture and included in *Back up everything*. Your key stays on this device, only if you choose, and is never exported.
  - AI-written notes are marked "✦ AI" in the app and "(AI)" in exports.
  - Shows tokens and an estimated cost per answer, and asks before sending a very large lecture.
  - Follow-up questions reuse the cached lecture, which costs about a tenth of the price. With Claude, *AI settings → Keep the lecture cached for* can keep the cache for 1 hour instead of 5 minutes, for study sessions with pauses.
  - Off until you set it up. Hide it completely with *AI settings → Hide Ask AI*. See [PRIVACY.md](PRIVACY.md).
- **Bold word starts** (`B`, or *More (⋯) → Bold word starts*): a reading aid that makes the first letters of every word heavier, so you can skim slides faster. It changes the slide itself, in its own font and colours, and keeps the layout. Highlights, search and area notes work exactly as before. Thumbnails and exports keep the original text. Off by default, remembered on this device.

## [1.2.0] - 2026-11-16

Faster note-taking: select text and start typing.

### Added
- **Default note colour:** pick the colour for new highlights and notes in *More (⋯) → Default note color* or from the command palette. It is remembered on this device and used by the **Note** button, `H` and `N`. The Note button shows the current colour.
- **Note when I select text** (on by default): selecting text with the mouse highlights it and opens its note with the cursor already in the box, so you can type straight away. Hold `Shift` while selecting to get the toolbar instead (highlight only, copy, find), or turn it off in *More (⋯)* or the command palette. On touchscreens the toolbar still appears so you can adjust the selection first.

### Fixed
- After clicking **Note** on selected text, the note box is ready for typing right away in every browser (Safari and Firefox could lose the cursor).

## [1.1.0] - 2026-11-05

The study release: features for revising, not just reading.

### Added
- **Drawing mode** (`D` or **✏ Draw**): draw on slides with a pen or highlighter in five colours and three sizes, erase strokes, and undo with `Ctrl+Z`. Works with a mouse, a touchscreen or a stylus. Drawings stay sharp at every zoom level, can get a note like any highlight, become flashcards, and are exported as vector lines in the PDF.
- **Study mode (flashcards):** every highlight or area with a note becomes a card. Reveal the answer, grade it (Again / Good / Easy), and spaced repetition schedules the next review. Diagram cards show the boxed part of the slide. Open it with **🎓 Study** or `S`.
- **Flashcards for Anki:** *Export → Flashcards for Anki* saves a file that Anki imports directly, tagged by lecture and page.
- **Search in the slides** (`Ctrl+F`): finds text on every page, including ones that aren't rendered yet, highlights all matches, and steps through them with `Enter` / `Shift+Enter`.
- **Page thumbnails and outline** (`T`): a sidebar with all pages, showing which ones have notes or flags, plus the PDF's table of contents when it has one.
- **Page flags:** mark slides ⭐ *exam-relevant* (`E`) or ❓ *question to ask* (`Q`). Filter by them in *All notes*. They appear in the Markdown and PDF exports and in the library.
- **Library search:** search the notes of all your lectures at once and jump straight to the right page.
- **Full backup:** back up every PDF and note in one file, and restore it on another computer or after clearing the browser.

### Changed
- **A fresh, modern design.**
  - The Inter font and a consistent icon set (Lucide) replace emoji icons.
  - Softer colours and depth, smooth animations, and a dark mode that looks the same everywhere.
  - A theme option: light, dark, or the same as your device.
- **A tidier toolbar.**
  - A Select / Area / Draw switcher, with Study and Export at the top.
  - Page navigation and zoom moved to a small floating bar over the slides.
  - Everything else lives in the ⋯ menu.
- **Command palette** (`Ctrl+K`): search and run every action, or jump to any lecture.
- **Library as cards:** a preview of each lecture, a progress bar, and badges for exam pages, questions and cards due. Lectures can be grouped into **courses**.
- **Proper dialogs** instead of browser pop-ups for important choices (which notes to keep, removing a lecture, restoring a backup).
- The text selection popover can also **copy** the text or **search** the slides for it.
- **On phones**, the notes panel is a bottom sheet you can drag up and down.
- The library shows exam and question counts and how many cards are due for review.

## [1.0.0] - 2026-11-05

The first public release.

### Added
- **Hosted web app and homepage** on GitHub Pages, plus an offline download (`uni-pdf.zip`) on every release.
- **Install as an app (PWA)** with full offline support. When installed in Chrome or Edge, PDFs can be opened straight from the file manager.
- **Demo lecture**: one click on the start screen opens a realistic sample deck to try everything on.
- **Keyboard shortcut help** (`?` or the toolbar button) and an *O* shortcut for opening a PDF.
- **Undo** after deleting a highlight or note.
- **Touch support**: long-press text on phones and tablets to get the highlight toolbar, with larger touch targets.
- New start screen with a short how-to, and links to the source and the bug tracker.
- App icon, social preview image, and accessibility labels on toolbar buttons and menus.
- End-to-end test suite (Playwright), linting, and CI.

### Changed
- Renamed to **uni-pdf**. Existing notes, backups and editable PDFs from *Lecture Notes PDF* keep working.
- Area mode now turns itself off after drawing one box.
- The toolbar stays on one row on laptop screens and is more compact on phones.
- Deleting a highlight no longer asks for confirmation (use Undo instead).

### Earlier
- Text highlights in four colours, notes anchored to text, area notes, per-page and lecture notes, search, PDF / editable PDF / Markdown / JSON export, dark mode, and local storage in IndexedDB.
