# Scribe App - AI-Powered Script Editor with Voice & Fine-Tuning

Scribe is a shared workspace for drafting, editing and illustrating video scripts with voice input and optional AI assistance.

## 🎬 MCP YouTube Server

This project integrates with the [MCP YouTube Server](https://github.com/anisayari/MCP-youtube-server) for enhanced YouTube content analysis and script generation. The MCP server provides advanced YouTube API integration for transcript extraction, video analysis, and content research capabilities.

## 🚀 Features

- **Script editing** with tab-local drafts and per-document Firestore autosave
- **AI Voice Assistant**: OpenAI Realtime API integration for voice interactions
- **Custom Fine-Tuning**: Train custom GPT models on your writing style
- **Multi-format Support**: Import scripts from PDF, DOCX, TXT files
- **Professional UI**: Modern, responsive interface built with Next.js and Tailwind CSS

## 🛠 Tech Stack

- **Frontend**: Next.js 15.5, React 19, TypeScript
- **Styling**: Tailwind CSS, Radix UI components
- **Backend**: Next.js API Routes, Firebase Admin SDK
- **Database**: Firestore through server-side routes
- **AI Integration**: 
  - OpenAI GPT-4 for chat
  - OpenAI Realtime API for voice
  - OpenAI Fine-tuning API for custom models
- **File Processing**: PDF.js, Mammoth.js for document parsing

## Quick start

Use Node.js 24 LTS and npm. From the repository root, run

```bash
npm ci
npm test
npm run typecheck
npm run lint
npm run build
npm run dev -- --hostname 127.0.0.1
```

Open [the workspace](http://127.0.0.1:3000). No credentials are needed
for the build, automated tests or a local demonstration. Enable **Test Mode**
before submitting a prompt to the generator. Both generation paths then
return a sample draft without a model call, YouTube search or database write.
On the start page, this also disables recording and AI prompt enhancement.
Importing UTF-8 TXT or Markdown files inserts their text in the visible prompt
for review. The combined prompt must fit within 20,000 characters.
Inside the editor, voice, image generation, selection actions, typing
suggestions and training are separate features that may incur costs.

## Access and services

Copy `.env.example` to an ignored `.env.local` and set only the services you use.

- Production requires an exact HTTPS `SCRIBE_ORIGIN` such as
  `https://scribe.example.org` without a trailing slash and a random
  `SCRIBE_PASSWORD` of 32–160 printable ASCII characters without spaces.
  Use the login `scribe`. Preserve the original Host header at your trusted
  reverse proxy. Browser writes must include the same Origin. Local development
  without credentials is allowed only on loopback. Keep the dev server local.
- Everyone with the shared password can access all scripts, delete content
  and initiate billable requests. Use a private deployment with a request size
  limit, rate limiting, a provider spending cap and HTTPS. Never store client
  or customer material in a public demo.
- Firestore uses `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL` and
  `FIREBASE_PRIVATE_KEY` on the server. Use a least-privilege service account
  and deny direct access from public clients. No public Firebase credentials
  are needed. The development connectivity page performs only a read.
- Configure `OPENAI_API_KEY` for live generation, voice or training. Confirm
  model availability with your provider. The project still uses historical
  preview models. For image generation configure the HTTPS
  `CLOUD_FUNCTION_BASE_URL` separately. Remove old diagnostic files from any
  previous deployment after reviewing your retention requirements.
- By default the editor uses local system fonts. To enable the original
  external Adobe Fonts stylesheet, set `SCRIBE_TYPEKIT=true` before building.
- Never commit live credentials. Replace any key or password previously
  included in examples or Git history. Changing the current file alone cannot
  revoke an exposed credential.

## Drafts and recovery

Saved links contain an ID. Generated results that were not saved are stored
in the current tab and opened by an opaque draft key. **Save to workspace**
makes a draft available on other devices. **Download copy** exports the current
document as JSON. Close the tab only after saving or downloading a copy.

On the home page choose **Open a downloaded copy** to reopen a UTF-8 JSON
draft or generated result (up to 8 MiB and subject to browser storage space).
Each import uses a fresh tab-local ID. The workspace stays unchanged until
you choose **Save to workspace**. Linked images become alternative text
unless you opt in to loading their external addresses before choosing the
file. Only open linked images from a trusted source.

A previously shared link containing document text may still appear in old
browser or proxy logs. Replace it with the ID-based link.

Edits queue independently for each document. The workspace merges quick
title and body changes and flushes pending updates when a tab becomes hidden.
If a save fails, use **Save now** to retry. Writes time out after 30 seconds.
If creating a script times out, check your workspace before retrying because
the first request may have succeeded. When the editor itself loads but
the workspace is unreachable, a pending edit in this tab can still be opened,
edited and downloaded. This local copy includes only the title and text.
**Retry** checks the workspace version and restores the outline and target
duration without replacing your edits. It sends no update. A missing or
unverified server copy cannot be overwritten. When another editor changes
the server version, automatic writes stop. **Compare with server version**
shows the saved title and text. Download a copy before choosing **Use server
version** to discard local changes, or confirm **Save now** to replace the
version you reviewed. If the server changes again, you will be asked to
review the newer copy. A storage warning means recent edits may be lost if
you leave the tab.

For API clients, `GET /api/scripts/{id}` returns a `revision` string. Pass
it in double quotes as the `If-Match` header on each PUT, then use the new
revision returned by the write. The returned revision must advance. For large
projects the editor can omit the duplicate `script` section cache at creation
to respect the 850,000-byte request limit. The current `content` field always
takes precedence over a previously generated script.
A 412 response requires fetching and reviewing
the current version before retrying. Older clients that omit this header and
batch writes do not get this protection. The progress channel is process-local
and needs a single instance or sticky routing.

## Preview, timing and images

**Preview** shows a read-only script. **Timeline** uses the section headings
and explicit timestamps in the editor. Untimed sections share the remaining
time by word count where possible. Estimated durations are labeled.

**Search images** in the document toolbar uses Pexels by default and needs
`PEXELS_API_KEY`. Paid fallback search and generation require enabling the
checkbox in that dialog. The advanced generator has its own provider settings.
Review the license for each image before using it. In the **Images** view,
check the requested count before starting generation. Download results before
editing the script or closing the tab. Leaving the view stops pending work
in this browser. Providers may still charge for a request already received.

## Training and voice

Use documents you have permission to share. Import UTF-8 TXT, DOCX or PDF
with selectable text. Upload up to eight documents of 5 MiB each. Each needs
100–500,000 characters and PDFs can have up to 100 pages. The importer
preserves blank lines between paragraphs. Use only trusted documents.
Jobs require 10–2,000 distinct examples. Keep paragraphs longer than 50
characters. Starting a job sends examples to OpenAI after a confirmation.
Check the provider dashboard for uploaded files and jobs before retrying.

Typing suggestions are off initially. Opening the assistant sends up to
200 recent characters after a pause. Voice uses a temporary session token.
The configured realtime voice model is independent of training job selection.

## 📁 Project Structure

```
scribe-app/
├── app/
│   ├── api/              # API routes
│   │   ├── fine-tuning/  # Fine-tuning endpoints
│   │   ├── session/      # Voice session management
│   │   └── parse-file/   # File parsing
│   ├── page.tsx          # Main editor page
│   └── layout.tsx        # Root layout
├── components/
│   ├── DocumentEditor.tsx    # Main editor component
│   ├── VoiceControl.tsx      # Voice interface
│   ├── FineTuningPanel.tsx   # Fine-tuning UI
│   └── FileUpload.tsx        # File upload handler
├── lib/
│   └── firebase-admin.ts     # Firebase admin config
└── public/                   # Static assets
```

## 🔐 Security

- API keys are stored in environment variables
- Firebase Admin SDK for server-side operations
- Browser requests go through the authenticated workspace
- OpenAI API calls are proxied through API routes

## ✅ Development Status

### Completed Features
- [x] Document editing with recovery after interrupted saves
- [x] Firebase Firestore integration
- [x] OpenAI voice assistant with Realtime API
- [x] Fine-tuning pipeline for custom models
- [x] File upload support (PDF, DOCX, TXT)
- [x] Rich text editor with formatting toolbar
- [x] **AI typing assistant that monitors writing in real-time**
- [x] **Context-aware selection menu with AI actions**
- [x] API endpoints for all AI features
- [x] Responsive UI design

### In Progress
- [ ] Testing AI selection actions (rewrite, expand, summarize)
- [ ] Testing fine-tuning with actual training data
- [ ] Optimizing real-time typing analysis performance

### TODO
- [ ] Add user authentication
- [ ] Add export functionality (PDF, DOCX)
- [ ] Enhance voice commands with more actions
- [ ] Add collaborative cursors for multi-user editing
- [ ] Implement script templates library
- [ ] Add analytics dashboard
- [ ] Support for multiple languages in AI features
- [ ] Keep a browsable history of saved versions
- [ ] Add offline mode support
- [ ] Create browser extension for cross-platform editing

## 🤝 Contributing

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## 📄 License

This project is licensed under the MIT License.

## 🆘 Troubleshooting

### Firebase Permission Errors
- Check Firestore access for the server service account
- Verify service account credentials are correct
- Ensure Firestore is enabled in your Firebase project

### OpenAI API Errors
- Verify your API key is valid and has sufficient credits
- Check that you're using a model that supports fine-tuning
- Ensure training data meets OpenAI's requirements (min 10 examples)

### Voice Features Not Working
- Check browser permissions for microphone access
- Ensure you're using a supported browser (Chrome, Edge, Safari)
- Verify OpenAI Realtime API access is enabled for your account

## 📧 Support

For issues and questions, please open an issue on GitHub.