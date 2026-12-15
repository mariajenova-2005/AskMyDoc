# AskMyDoc: chat with your own document

AskMyDoc is an AI program for chatting with your own document (PDF, Word, text or markdown).

**What makes it unique:**

1. **Every answer is proven.** Each answer sentence must cite a sentence of your document, like **[S12]**. An auditor checks each claim against that sentence and marks it **verified**, **loosely supported** or **unverified**.
2. **It never guesses.** If your document doesn't cover the question, it says so and shows the closest topics it does cover.
3. **The database is the search engine.** Search runs inside Supabase Postgres using full-text search plus trigram similarity (which tolerates typos). There are no embeddings and no vector database.
4. **You can see where answers come from.** A document map in the sidebar shows every sentence as a small square, and the sentences an answer cites are highlighted.
5. **It remembers.** Your documents, chats and reading progress are saved in a personal library.

---

## Tech stack (kept simple)

| Part | Technology |
|---|---|
| Frontend | HTML, CSS and JavaScript (one file, no framework, no build step) |
| Backend | **Supabase**: a Postgres database, row level security and one Edge Function |
| Search | A Postgres SQL function: full-text search + `pg_trgm` trigram similarity |
| AI | Claude, called from the Supabase Edge Function (optional) |
| File reading | PDF.js (PDF) and Mammoth.js (Word), bundled in `lib/` |

---

## How to run it

You need **Python 3** and a modern browser (Chrome, Edge, Firefox or Safari).

1. Unzip the folder.
2. Start it:
   - **Windows:** double-click `start-windows.bat`
   - **Mac or Linux:** run `python3 run.py`
3. Your browser opens at **http://localhost:8000/index.html**.
4. Check that the header says **Supabase connected**.
5. Click **Open document**, pick a file (try `samples/`), and ask questions.

The app is already connected to a Supabase project where the database and the Edge Function are set up. `config.js` holds the project address.

### Turning on Claude answers (optional)

Without an AI key, the app still works: it answers with the best sentences straight from your document. To let Claude write the answers:

1. In the Supabase dashboard, open **Edge Functions → Secrets**.
2. Add a secret named `ANTHROPIC_API_KEY` with your Anthropic API key.
3. Reload the app. A **Claude** button appears next to **On-device**.

### Using your own Supabase project instead

1. Create a project at supabase.com.
2. Open the **SQL Editor**, paste in `supabase/migrations/001_askmydoc.sql` and run it.
3. Deploy the function: `supabase functions deploy askmydoc` (from this folder, with the Supabase CLI).
4. Put your project URL and **anon** key into `config.js`.

---

## How it works

```
Your file ─► 1. Read in the browser (PDF.js / Mammoth.js), split into sentences S1, S2, S3 …
         ─► 2. Saved to Supabase: amd_documents and amd_sentences tables
         ─► 3. You ask a question
         ─► 4. Silence detector: are the question's words in the document at all?
         ─► 5. Postgres search: amd_search() = full-text rank + trigram similarity, merged
         ─► 6. Answer
                • On-device: the best non-repeating sentences
                • Claude: the askmydoc Edge Function, where Claude can call
                  search_document to search Postgres again by itself
         ─► 7. Auditor checks every claim against its cited sentence
                (shared words, near-spellings, every number)
         ─► 8. Answer shown with badges and an evidence score; cited sentences are highlighted in the map;
                the chat and reading progress are saved (amd_messages)
```

### Database tables

| Table | What it stores |
|---|---|
| `amd_documents` | Name, sections, sentence count, which sentences you've explored |
| `amd_sentences` | Every sentence with its number and section, plus a full-text index and a trigram index |
| `amd_messages` | Your questions and the audited answers |

**Privacy:** each browser creates a random library key and sends it with every request. Row level security only returns rows with that key, so each browser sees only its own library. No login is needed.

---

## Features

| Feature | How to use it |
|---|---|
| Ask | Type and press Enter, or tap the microphone to speak |
| Evidence | Click a source tag like **S6** to see that sentence in context |
| My library | Reopen any saved document with its chat and progress, or delete it |
| Summarize | A short summary built from the key sentence of each section |
| Quiz me | Fill-in-the-blank questions from your document |
| Topic map | The main words of each section. Tap one to ask about it |
| What haven't I read? | How much of each section you have explored |
| Read aloud | The speaker button reads an answer out |

---

## Project structure

```
AskMyDoc/
├── index.html                  the web app (interface, document map, auditor)
├── config.js                   Supabase project URL and anon key
├── run.py                      starts a local server and opens the app
├── start-windows.bat           double-click to start on Windows
├── start-mac-linux.sh          start on Mac or Linux
├── lib/                        Supabase client, PDF.js, Mammoth.js (bundled)
├── samples/                    a sample guide as .md, .docx and .pdf
└── supabase/
    ├── migrations/001_askmydoc.sql   tables, security rules, search function
    └── functions/askmydoc/index.ts          Edge Function that asks Claude
```
