# Privacy

**Short version: uni-pdf never sees your files or your notes.** The optional AI assistant only sends data to the AI provider you set up yourself, and only when you ask it something (see [Optional: Ask AI](#optional-ask-ai)).

- uni-pdf is a set of static files (HTML, CSS, JavaScript) that runs entirely in your web browser. There is no uni-pdf server, account system or database.
- PDFs you open and the notes you write are stored on your own device, in your browser's IndexedDB storage. They are never uploaded anywhere.
- There are no analytics, trackers, cookies, ads, or third-party scripts. All libraries are bundled with the app, so it makes no requests to other websites.
- The hosted version is served by GitHub Pages. Like any web host, GitHub may log basic request data (such as IP address and pages requested) when your browser downloads the app files. See [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). The offline download avoids this completely.
- Your data is deleted when you remove a PDF from the library or clear this site's data in your browser settings. Export a backup first if you want to keep it.
- Exports (PDF, Markdown, JSON) are generated on your device and saved wherever you choose.

## Optional: Ask AI

uni-pdf has an optional AI assistant ("Ask AI"). It is **off until you set it up with your own API key**, and nothing is sent anywhere until you ask a question.

- **Where data goes:** straight from your browser to the AI provider *you* choose: Anthropic (Claude), Google (Gemini), or an OpenAI-compatible service at the address you enter (for example OpenAI, OpenRouter, or a model running on your own computer with Ollama). uni-pdf has no server in between and never sees your questions, your lecture or your key. The provider's own privacy policy applies to what you send it.
- **Gemini free tier:** if your Gemini API key is not from a Google Cloud project with billing, Google's [Gemini API terms](https://aistudio.google.com/docs/terms) let Google use what you send to improve its products, and human reviewers may read it. Google advises against sending personal or confidential information on the free tier. This does not apply with a billed project, or to users in the EU/EEA, Switzerland and the UK, who get the paid-tier terms either way.
- **What is sent, when you ask a question:** the lecture you have open (the PDF itself, or only its text if you choose "Only the slide text"), your question, the page you are on, any passage or area you ask about, and, unless you turn it off, your notes, highlights and page flags for that lecture.
- **Your API key** is stored only in this browser (in `localStorage`), and only if you tick "Remember the key on this device". It is never included in exports or backups. "Forget the key" in AI settings removes it.
- **Chats** are saved in this browser with the lecture, and are included in *Back up everything* so you can restore them. Removing a lecture deletes its chats.
- Anything the AI writes is only added to your notes when you click Save, and is marked as AI-written.
- You can hide the feature completely: *AI settings → Hide Ask AI*, or the command palette.

Questions? [Open an issue](https://github.com/ArsimSaliu/uni-pdf/issues). Responsible for this project: Arsim Saliu, Austria (see the [Impressum](https://arsimsaliu.github.io/uni-pdf/impressum.html)).
