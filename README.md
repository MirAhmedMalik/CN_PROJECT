# ChatNet

A real-time chat and voice call web app built for a Computer Networks project.

## Features

- Sign up and sign in with Supabase Auth
- Online / offline user list
- Text messages encrypted in the browser (ECDH P-256 + AES-GCM)
- Image and voice messages
- Peer-to-peer voice calls (WebRTC, signaled over WebSocket)

## Tech stack

| Part | Tools |
| --- | --- |
| Frontend | React, Vite, simple-peer, Web Crypto API |
| Backend | FastAPI, WebSockets |
| Database, auth, storage | Supabase |

## Screenshots, step by step

The screenshots use made-up accounts and a simulated server, not a live database.

### 1. Create an account
![Sign up](docs/01-signup.png)

### 2. Sign in
![Sign in](docs/02-login.png)

### 3. Pick a user
The sidebar shows other users and whether they are online.

![User list](docs/03-contacts.png)

### 4. Chat
Type a message and press **Send**. The buttons above the box add emoji, images and voice notes.

![Chat](docs/04-chat.png)

### 5. Answer a voice call
Press **Voice Call** to call someone. The other user can accept or reject.

![Incoming call](docs/05-incoming-call.png)

## Run it locally

You need Python 3.12, Node.js and a Supabase project.

### 1. Set up Supabase
1. Run `supabase_schema.sql` in the Supabase SQL editor.
2. Create a public storage bucket named `chat_media`, and add a policy that lets signed-in users upload to it.

### 2. Start the backend
```bash
cd backend
cp .env.example .env    # add your SUPABASE_URL and SUPABASE_KEY
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

### 3. Start the frontend
```bash
cd frontend
cp .env.example .env    # add your VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm install
npm run dev
```

Open the address Vite prints. To try chat and calls, sign in as two different users in two different browsers, and allow microphone access.

## Known limitations

- The WebSocket server does not verify the login token's signature. Do not use this app for real private conversations.
- Images and voice notes are not end-to-end encrypted.
- The private key is stored in the browser. Signing in on another device creates a new key, so older messages cannot be read there.
