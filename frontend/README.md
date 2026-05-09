# ChatNet 

ChatNet is a modern, real-time secure communication application built with React, FastAPI, and Supabase. It offers robust end-to-end encrypted text messaging, high-quality WebRTC voice calls, and media sharing.

##  Features

- **End-to-End Encrypted Text Chat**: All text messages are encrypted in the browser using the Web Crypto API (ECDH P-256 + AES-GCM) before leaving your device.
- **WebRTC Voice Calls**: Low-latency, peer-to-peer voice calling with real-time network quality metrics (latency, jitter, packet loss).
- **Media Sharing**: Send images and record voice notes directly in the browser using Supabase Storage.
- **Real-Time Presence**: See exactly who is online and available.
- **Secure Authentication**: User management powered by Supabase Auth with automatic profile provisioning.

##  Tech Stack

- **Frontend**: React 18, Vite, React Router, Simple-Peer (WebRTC)
- **Backend / Signaling**: Python, FastAPI, WebSockets
- **Database & Storage**: Supabase (PostgreSQL, Row Level Security, Buckets)

---

##  Step-by-Step Setup Guide

### 1. Prerequisites
- **Node.js** (v18 or higher)
- **Python** (v3.9 or higher)
- A free account on [Supabase](https://supabase.com)

### 2. Supabase Configuration
1. Create a new project in your Supabase dashboard.
2. Navigate to the **SQL Editor** in Supabase.
3. Copy the entire contents of the `supabase_schema.sql` file from this repository and run it in the SQL Editor. This sets up all necessary tables, Row Level Security (RLS) policies, and database triggers.
4. Go to **Storage** and create a new public bucket named `chat_media`. Make sure to set the bucket policies to allow authenticated users to upload and read files.
5. Go to **Project Settings -> API** to retrieve your `Project URL` and `anon public` key.

### 3. Environment Variables Setup
You need to configure both the frontend and backend with your Supabase credentials.

**Backend (`backend/.env`)**
Create the file and add:
```env
SUPABASE_URL=your_project_url_here
SUPABASE_KEY=your_anon_public_key_here
```

**Frontend (`frontend/.env`)**
Create the file and add:
```env
VITE_SUPABASE_URL=your_project_url_here
VITE_SUPABASE_ANON_KEY=your_anon_public_key_here
```

### 4. Running the Backend Server
Open a terminal instance and run the FastAPI server:

```powershell
cd backend
# Install Python dependencies
pip install -r requirements.txt
# Start the server (runs on port 8000)
python main.py
```
*You can verify the backend is running by opening `http://localhost:8000/api/health` in your browser.*

### 5. Running the Frontend Application
Open a **second** terminal instance for the React application:

```powershell
cd frontend
# Install Node dependencies
npm install
# Start the development server
npm run dev
```
*The React app will typically be available at `http://localhost:5173`.*

---

##  Security Note on E2E Encryption
When you log in, your browser locally generates a unique private/public key pair. The public key is uploaded to Supabase, but the private key *never leaves your session memory*. When you send a text message, it is encrypted locally using an AES-GCM shared secret derived from your private key and the recipient's public key. Messages in the Supabase database are stored purely as ciphertext.
