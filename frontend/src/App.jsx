import { useEffect, useState, useRef } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { supabase } from './supabaseClient';
import Login from './pages/Login';
import Signup from './pages/Signup';
import Dashboard from './pages/Dashboard';
import { generateKeyPair, exportPublicKey, exportPrivateKeyJwk, importPrivateKeyJwk } from './crypto';

function App() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [privKey, setPrivKey] = useState(null);

  // Ref guards against stale closures triggering duplicate key generation
  const keyGenerated = useRef(false);

  // --- E2E Encryption Setup ---
  // On login: if a key already exists in localStorage for this user, reuse it.
  // Only generate a fresh key if none exists (new user / new browser / after clear).
  const setupEncryption = async (currentSession) => {
    if (!currentSession?.user || keyGenerated.current) return;
    keyGenerated.current = true;

    const userId = currentSession.user.id;
    const privStorageKey = `chatnet_privkey_${userId}`;
    const pubStorageKey = `chatnet_pubkey_${userId}`;

    try {
      const existingJwk = localStorage.getItem(privStorageKey);
      const existingPub = localStorage.getItem(pubStorageKey);

      let privateKey;
      let pubKeyB64;

      if (existingJwk && existingPub) {
        // Reuse persistent key from localStorage — keeps all old encrypted messages readable
        privateKey = await importPrivateKeyJwk(existingJwk);
        pubKeyB64 = existingPub;
      } else {
        // First time on this device — generate a fresh keypair and store it
        const keyPair = await generateKeyPair();
        privateKey = keyPair.privateKey;
        pubKeyB64 = await exportPublicKey(keyPair.publicKey);

        const privJwk = await exportPrivateKeyJwk(privateKey);
        localStorage.setItem(privStorageKey, privJwk);
        localStorage.setItem(pubStorageKey, pubKeyB64);
      }

      // Always re-upload the public key so Supabase has the latest version
      const { error: updateError } = await supabase
        .from('users')
        .update({ public_key: pubKeyB64 })
        .eq('id', userId);

      if (updateError) {
        keyGenerated.current = false;
        console.error(
          "❌ Failed to upload public key. Did you run the SQL migration?\n" +
          "ALTER TABLE public.users ADD COLUMN IF NOT EXISTS public_key text;\n",
          updateError
        );
        return;
      }

      setPrivKey(privateKey);

    } catch (err) {
      keyGenerated.current = false;
      console.error("Encryption setup failed:", err);
    }
  };

  useEffect(() => {
    if (supabase) {
      // 1. Initial load: Check if there's an active session token right away
      supabase.auth.getSession().then(({ data: { session } }) => {
        setSession(session);
        setupEncryption(session);
        setLoading(false);
      });

      // 2. Real-time hook: Listen for login/logout events happening in other tabs
      const {
        data: { subscription },
      } = supabase.auth.onAuthStateChange((_event, session) => {
        setSession(session);
        if (session) setupEncryption(session);
        else {
          keyGenerated.current = false; // Reset on logout so next login re-runs setup
          setPrivKey(null);
        }
      });

      return () => subscription.unsubscribe();
    } else {
      setLoading(false);
    }
  }, []);

  if (loading) {
    return <div style={{display: 'flex', height: '100vh', justifyContent: 'center', alignItems: 'center'}}>Loading...</div>;
  }

  return (
    <Router>
      <div className="app-container">
        <Routes>
          <Route 
            path="/login" 
            element={!session ? <Login /> : <Navigate to="/" />} 
          />
          <Route 
            path="/signup" 
            element={!session ? <Signup /> : <Navigate to="/" />} 
          />
          <Route 
            path="/" 
            element={session ? <Dashboard session={session} privKey={privKey} /> : <Navigate to="/login" />} 
          />
        </Routes>
      </div>
    </Router>
  );
}

export default App;
