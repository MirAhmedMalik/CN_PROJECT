// crypto.js - Minimal browser native Web Crypto utility for E2E Encryption
// Implements ECDH P-256 for key agreement and AES-GCM for symmetric encryption

// 1. Generate an ECDH Key Pair
export async function generateKeyPair() {
  return await window.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true, // extractable
    ["deriveKey", "deriveBits"]
  );
}

// 2a. Export Private Key to JWK string (for localStorage persistence across sessions)
export async function exportPrivateKeyJwk(privateKey) {
  const jwk = await window.crypto.subtle.exportKey("jwk", privateKey);
  return JSON.stringify(jwk);
}

// 2b. Import Private Key from JWK string (restore from localStorage)
export async function importPrivateKeyJwk(jwkString) {
  const jwk = JSON.parse(jwkString);
  return await window.crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"]
  );
}

// 2. Export Public Key to Base64 (for storing in Supabase)
export async function exportPublicKey(cryptoKey) {
  const exported = await window.crypto.subtle.exportKey("raw", cryptoKey);
  const exportedAsBase64 = btoa(String.fromCharCode(...new Uint8Array(exported)));
  return exportedAsBase64;
}

// 3. Import Public Key from Base64 (from Supabase)
export async function importPublicKey(b64) {
  const binaryString = atob(b64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return await window.crypto.subtle.importKey(
    "raw",
    bytes,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    []
  );
}

// 4. Derive Shared AES-GCM Key (Shared Secret) from my private key and their public key
export async function deriveSharedSecret(myPrivateKey, theirPublicKey) {
  return await window.crypto.subtle.deriveKey(
    { name: "ECDH", public: theirPublicKey },
    myPrivateKey,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
}

// 5. Encrypt String -> "Base64(iv):Base64(ciphertext)"
export async function encryptMessage(sharedSecret, plaintext) {
  if (plaintext.startsWith('[IMAGE]') || plaintext.startsWith('[AUDIO]')) {
    return plaintext; // do not encrypt media links
  }
  const enc = new TextEncoder();
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await window.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv },
    sharedSecret,
    enc.encode(plaintext)
  );

  const ivB64 = btoa(String.fromCharCode(...iv));
  const ciphertextB64 = btoa(String.fromCharCode(...new Uint8Array(ciphertext)));
  return `${ivB64}:${ciphertextB64}`;
}

// 6. Decrypt "Base64(iv):Base64(ciphertext)" -> String
export async function decryptMessage(sharedSecret, payload) {
  if (payload.startsWith('[IMAGE]') || payload.startsWith('[AUDIO]')) {
    return payload; // do not decrypt media links
  }
  try {
    const parts = payload.split(":");
    if (parts.length !== 2) return payload; // Fallback for unencrypted/legacy plaintext
    const [ivB64, ciphertextB64] = parts;

    const ivStr = atob(ivB64);
    const iv = new Uint8Array(ivStr.length);
    for (let i = 0; i < ivStr.length; i++) iv[i] = ivStr.charCodeAt(i);

    const ctStr = atob(ciphertextB64);
    const ct = new Uint8Array(ctStr.length);
    for (let i = 0; i < ctStr.length; i++) ct[i] = ctStr.charCodeAt(i);

    const decryptedBuffer = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv },
      sharedSecret,
      ct
    );

    const dec = new TextDecoder();
    return dec.decode(decryptedBuffer);
  } catch (error) {
    console.error("Decryption failed:", error);
    return "[Encrypted/Unreadable Message]";
  }
}
