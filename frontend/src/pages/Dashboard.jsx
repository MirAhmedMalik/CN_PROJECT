import React, { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../supabaseClient';
import Peer from 'simple-peer';
import { importPublicKey, deriveSharedSecret, encryptMessage, decryptMessage } from '../crypto';

export default function Dashboard({ session, privKey }) {
  const [loading, setLoading] = useState(false);
  const [users, setUsers] = useState([]);
  const [selectedUser, setSelectedUser] = useState(null);
  const [sharedSecret, setSharedSecret] = useState(null);
  const [messages, setMessages] = useState([]);
  const [decryptedMessages, setDecryptedMessages] = useState([]);
  const [messageText, setMessageText] = useState("");
  const [showEmojis, setShowEmojis] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const fileInputRef = useRef(null);
  const EMOJIS = ['😀','😂','😅','😍','🙏','🔥','👍','👎','🎉','😢','😡','🤔','👀','💯','✨'];
  const ws = useRef(null);
  const navigate = useNavigate();

  // --- WebRTC State Variables ---
  const [stream, setStream] = useState(null);
  const [receivingCall, setReceivingCall] = useState(false);
  const [callerInfo, setCallerInfo] = useState(null); // { caller_id, signal }
  const [callAccepted, setCallAccepted] = useState(false);
  
  // Voice call network metrics
  const [metrics, setMetrics] = useState({ latency: 0, jitter: 0, packetLoss: 0 });
  
  // DOM Refs for audio playback and peer connection
  const myAudio = useRef();
  const remoteAudio = useRef();
  const connectionRef = useRef();

  // --- Step 1: Initial Setup ---
  // Request microphone permissions and initialize websocket configuration.
  useEffect(() => {
    // Attempt to access user microphone
    navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then((currentStream) => {
      setStream(currentStream);
      if (myAudio.current) myAudio.current.srcObject = currentStream;
    }).catch(err => console.error("Audio capture error:", err));

    let reconnectTimeout = null;

    // Connect to the Python FastAPI Socket
    const connectWebSocket = () => {
      if (!session?.user || !session?.access_token) return;
      
      ws.current = new WebSocket(`ws://localhost:8000/ws/${session.user.id}?token=${session.access_token}`);
      
      ws.current.onopen = () => {
        console.log("WebSocket connection established successfully");
        fetchUsers();
      };
      
      ws.current.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            
            if (data.type === 'chat') {
                // Deduplicate: don't add message if one with same id already exists in state
                setMessages((prev) => {
                  if (data.id && prev.some(m => m.id === data.id)) return prev;
                  return [...prev, data];
                });
            } else if (data.type === 'offer') {
                setReceivingCall(true);
                setCallerInfo({ caller_id: data.sender_id, signal: data.signal });
            } else if (data.type === 'answer') {
                if (connectionRef.current) {
                    connectionRef.current.signal(data.signal);
                    setCallAccepted(true);
                }
            } else if (data.type === 'ice-candidate') {
                if (connectionRef.current) {
                    connectionRef.current.signal(data.signal);
                }
            } else if (data.type === 'call-rejected' || data.type === 'end-call') {
                endCall(false);
            } else if (data.type === 'delete') {
                setMessages(prev => prev.filter(m => m.id !== data.message_id));
            }
        } catch (e) {
            console.error("Invalid WS message:", e);
        }
      };

      ws.current.onclose = () => {
        console.log("WebSocket disconnected. Reconnecting in 3s...");
        reconnectTimeout = setTimeout(connectWebSocket, 3000);
      };
      
      ws.current.onerror = (err) => {
        console.error("WebSocket Error:", err);
      };
    };

    // Setup operations on mount
    if (session?.user && session?.access_token) {
      (async () => {
        try {
            await supabase.from('users').upsert([
                { id: session.user.id, email: session.user.email, status: 'online' }
            ]);
        } catch(err) {
            console.error("Failed to set initial online status:", err);
        }
      })();
      fetchUsers();
      fetchAllHistory();
      connectWebSocket();
    }

    return () => {
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (ws.current) {
        ws.current.onclose = null; // Prevent reconnect loop on unmount
        ws.current.close();
      }
      if (connectionRef.current) connectionRef.current.destroy();
      if (stream) stream.getTracks().forEach(track => track.stop());
    };
  }, [session]);

  const fetchUsers = async () => {
    try {
      const { data } = await supabase.from('users').select('*').neq('id', session?.user?.id);
      if (data) {
        setUsers(data);
        return data; // Return fresh data so callers can use it immediately without waiting for state
      }
    } catch (e) {
      console.error(e);
    }
    return [];
  };

  const fetchAllHistory = async () => {
    if (!session?.user?.id) return;
    try {
      const { data } = await supabase
        .from('messages')
        .select('*')
        .or(`sender_id.eq.${session.user.id},receiver_id.eq.${session.user.id}`)
        .order('timestamp', { ascending: true });
      if (data) {
        setMessages(data);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    if (!supabase) return;
    const userSub = supabase
      .channel('users_channel')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'users' }, fetchUsers)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'users' }, fetchUsers)
      .subscribe();

    return () => supabase.removeChannel(userSub);
  }, []);

  useEffect(() => {
    let interval;
    if (callAccepted && connectionRef.current) {
      interval = setInterval(async () => {
        try {
          const peer = connectionRef.current;
          if (!peer._pc) return;
          
          const stats = await peer._pc.getStats();
          let currentLatency = 0;
          let currentJitter = 0;
          let currentPacketLoss = 0;
          
          stats.forEach(report => {
            if (report.type === 'candidate-pair' && report.state === 'succeeded') {
              currentLatency = report.currentRoundTripTime * 1000 || 0;
            }
            if (report.type === 'inbound-rtp' && report.kind === 'audio') {
              currentJitter = report.jitter * 1000 || 0;
              currentPacketLoss = report.packetsLost || 0;
            }
          });
          
          const newMetrics = {
            latency: Math.round(currentLatency),
            jitter: Math.round(currentJitter),
            packetLoss: currentPacketLoss
          };
          
          setMetrics(newMetrics);

          if (supabase && session?.user) {
             await supabase.from('metrics').insert({
               user_id: session.user.id,
               latency: newMetrics.latency,
               jitter: newMetrics.jitter,
               packet_loss: newMetrics.packetLoss
             }).execute();
          }
        } catch (e) {
            console.error("Error fetching stats", e);
        }
      }, 5000);
    }
    return () => clearInterval(interval);
  }, [callAccepted, session]);

  // Handle user logout and clear presence status
  const handleSignOut = async () => {
    setLoading(true);
    if (session?.user) {
      try {
        await supabase.from('users').update({ status: 'offline' }).eq('id', session.user.id);
      } catch (err) {
        console.error("Error setting offline status on logout");
      }
    }
    await supabase.auth.signOut();
    navigate('/login');
  };

  // --- Step 2: E2E Key Setup ---
  // Automatically derive a secure shared secret when we click on a user.
  // Re-runs when privKey arrives (async from App.jsx) or when we switch the selected user.
  useEffect(() => {
    (async () => {
      setSharedSecret(null);
      if (!privKey || !selectedUser) return; // Wait until App.jsx finishes key generation

      // Fetch fresh user list DIRECTLY — we can't rely on `selectedUser` from closed-over state
      // because React state updates are async. We use the returned data instead.
      const freshUsers = await fetchUsers();
      const freshSelectedUser = freshUsers.find(u => u.id === selectedUser.id);

      if (!freshSelectedUser) {
        console.warn("Selected user not found in fresh fetch.");
        return;
      }

      if (!freshSelectedUser.public_key) {
        // The other user hasn't logged in since E2E was added — their key doesn't exist yet
        console.warn("Other user has no public_key yet. They need to log out and back in.");
        return;
      }

      try {
        const theirPubKey = await importPublicKey(freshSelectedUser.public_key);
        const secret = await deriveSharedSecret(privKey, theirPubKey);
        setSharedSecret(secret);
      } catch (e) {
        console.error("Failed to derive shared secret.", e);
      }
    })();
  }, [selectedUser, privKey]);

  // --- Step 3: Decrypting History ---
  // Watches the encrypted history and dynamically decrypts items using AES-GCM
  useEffect(() => {
    (async () => {
      if (!selectedUser) {
        setDecryptedMessages([]);
        return;
      }
      
      // Keep only the messages exchanged between current user and selected user
      const filtered = messages.filter(
        (m) => (m.sender_id === session?.user?.id && m.receiver_id === selectedUser.id) || 
               (m.sender_id === selectedUser.id && m.receiver_id === session?.user?.id)
      );

      const decrypted = [];
      for (const msg of filtered) {
        const decMsg = { ...msg };
        if (sharedSecret) {
            decMsg.message = await decryptMessage(sharedSecret, msg.message);
        }
        decrypted.push(decMsg);
      }
      setDecryptedMessages(decrypted);
    })();
  }, [messages, selectedUser, sharedSecret, session?.user?.id]);

  // --- Step 4: Encrypt & Send Messages ---
  const handleSendMessage = async (e) => {
    e.preventDefault();
    if (!messageText.trim() || !selectedUser || !ws.current) return;
    
    if (!sharedSecret) {
      alert("Cannot send. Please ask the other user to Sign Out then Sign In again to generate their encryption keys.");
      return;
    }

    // Encrypt the outgoing text message (returns a Base64 iv:ciphertext payload)
    const ciphertext = await encryptMessage(sharedSecret, messageText);

    // Generate a UUID locally so we can send via WebSocket IMMEDIATELY (no waiting for DB)
    const msgId = crypto.randomUUID();

    // Send via WebSocket first — this makes the message appear instantly on both screens
    ws.current.send(JSON.stringify({
      type: "chat",
      id: msgId,
      receiver_id: selectedUser.id,
      message: ciphertext,
      sender_id: session.user.id
    }));

    // Insert to Supabase in the background using the same UUID
    supabase.from('messages').insert({
      id: msgId,
      sender_id: session.user.id,
      receiver_id: selectedUser.id,
      message: ciphertext
    }).then(({ error }) => {
      if (error) console.error("Failed to persist message to database:", error);
    });
    
    setMessageText("");
  };

  // --- Step 4.5: Delete Messages ---
  const handleDeleteMessage = async (msgId, rawMessageContent) => {
    if (!window.confirm("Delete this message for everyone?")) return;

    try {
      // 1. Delete from Supabase Database
      const { error } = await supabase.from('messages').delete().eq('id', msgId);
      if (error) {
        alert("Failed to delete message. Ensure you have run the delete SQL policy.");
        return;
      }

      // 2. If it's a media file, try to delete it from Storage to save space
      if (rawMessageContent.startsWith('[IMAGE]') || rawMessageContent.startsWith('[AUDIO]')) {
         const url = rawMessageContent.substring(7);
         const fileName = url.split('/').pop();
         await supabase.storage.from('chat_media').remove([fileName]);
      }

      // 3. Remove it immediately from our own screen
      setMessages(prev => prev.filter(m => m.id !== msgId));
      
      // 4. Tell the other person's browser to delete it via WebSocket
      ws.current.send(JSON.stringify({
        type: "delete",
        receiver_id: selectedUser.id,
        message_id: msgId
      }));
    } catch (err) {
      console.error(err);
    }
  };

  const handleImageUpload = async (e) => {
    const file = e.target.files[0];
    if (!file || !selectedUser) return;
    
    setUploadingMedia(true);
    const fileExt = file.name.split('.').pop();
    const fileName = `${session.user.id}_${Date.now()}.${fileExt}`;
    
    try {
      const { data, error } = await supabase.storage.from('chat_media').upload(fileName, file);
      if (error) throw error;
      
      const { data: { publicUrl } } = supabase.storage.from('chat_media').getPublicUrl(fileName);
      const msgContent = `[IMAGE]${publicUrl}`;
      
      ws.current.send(JSON.stringify({ type: "chat", receiver_id: selectedUser.id, message: msgContent }));
      await supabase.from('messages').insert({ sender_id: session.user.id, receiver_id: selectedUser.id, message: msgContent });
    } catch (err) {
      console.error(err);
      alert("Failed to upload image.");
    } finally {
      setUploadingMedia(false);
      e.target.value = null;
    }
  };

  const toggleRecording = async () => {
    if (!selectedUser) return;
    if (isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    } else {
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mediaRecorder = new MediaRecorder(audioStream);
        mediaRecorderRef.current = mediaRecorder;
        audioChunksRef.current = [];

        mediaRecorder.ondataavailable = e => {
          if (e.data.size > 0) audioChunksRef.current.push(e.data);
        };

        mediaRecorder.onstop = async () => {
          setUploadingMedia(true);
          try {
            const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
            const fileName = `audio_${session.user.id}_${Date.now()}.webm`;
            const { data, error } = await supabase.storage.from('chat_media').upload(fileName, audioBlob);
            if (error) throw error;
            
            const { data: { publicUrl } } = supabase.storage.from('chat_media').getPublicUrl(fileName);
            const msgContent = `[AUDIO]${publicUrl}`;
            
            ws.current.send(JSON.stringify({ type: "chat", receiver_id: selectedUser.id, message: msgContent }));
            await supabase.from('messages').insert({ sender_id: session.user.id, receiver_id: selectedUser.id, message: msgContent });
          } catch (err) {
            console.error(err);
          } finally {
            setUploadingMedia(false);
            audioStream.getTracks().forEach(track => track.stop());
          }
        };
        mediaRecorder.start();
        setIsRecording(true);
      } catch (err) {
        alert("Microphone access required for voice notes.");
      }
    }
  };

  // --- Step 5: WebRTC Voice Calling Setup ---
  const callUser = (id) => {
    if (!stream) return alert("Microphone access required.");
    
    // Create new simple-peer initiating the connection
    const peer = new Peer({
      initiator: true,
      trickle: true,
      config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] },
      stream: stream
    });

    peer.on("signal", (data) => {
      if (data.type === 'offer') {
          ws.current.send(JSON.stringify({ type: "offer", receiver_id: id, signal: data }));
      } else {
          ws.current.send(JSON.stringify({ type: "ice-candidate", receiver_id: id, signal: data }));
      }
    });

    peer.on("stream", (remoteStream) => {
      if (remoteAudio.current) remoteAudio.current.srcObject = remoteStream;
    });

    peer.on('close', () => endCall(false));

    connectionRef.current = peer;
  };

  const answerCall = () => {
    setCallAccepted(true);
    
    const peer = new Peer({
      initiator: false,
      trickle: true,
      config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] },
      stream: stream
    });

    peer.on("signal", (data) => {
      if (data.type === 'answer') {
          ws.current.send(JSON.stringify({ type: "answer", receiver_id: callerInfo.caller_id, signal: data }));
      } else {
          ws.current.send(JSON.stringify({ type: "ice-candidate", receiver_id: callerInfo.caller_id, signal: data }));
      }
    });

    peer.on("stream", (remoteStream) => {
      if (remoteAudio.current) remoteAudio.current.srcObject = remoteStream;
    });

    peer.on('close', () => endCall(false));

    peer.signal(callerInfo.signal);
    connectionRef.current = peer;
    setReceivingCall(false);
  };

  const endCall = (emitEnd = true) => {
    if (emitEnd && ws.current) {
        if (callerInfo) {
            ws.current.send(JSON.stringify({ type: 'end-call', receiver_id: callerInfo.caller_id }));
        } else if (selectedUser) {
            ws.current.send(JSON.stringify({ type: 'end-call', receiver_id: selectedUser.id }));
        }
    }
    
    if (connectionRef.current) {
        connectionRef.current.destroy();
    }
    
    setCallAccepted(false);
    setReceivingCall(false);
    setCallerInfo(null);
  };


  // `filteredMessages` was replaced by state `decryptedMessages`

  return (
    <div className="dashboard-container" style={{ display: 'flex', height: '100vh', padding: 0, maxWidth: '100vw', margin: 0 }}>
      {/* Hidden Audio Elements */}
      <audio playsInline muted ref={myAudio} autoPlay />
      <audio playsInline ref={remoteAudio} autoPlay />

      {/* Sidebar */}
      <div className="sidebar" style={{ width: '300px', borderRight: '1px solid rgba(255,255,255,0.1)', backgroundColor: 'var(--surface-color)', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '1.5rem', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
          <h2 className="dashboard-title" style={{ fontSize: '1.5rem', margin: 0 }}>ChatNet</h2>
          <div className="user-info" style={{ marginTop: '1rem', fontSize: '0.875rem' }}>
            <span className="status-indicator"></span>
            <span style={{ fontWeight: 500, color: 'var(--text-muted)' }}>{session?.user?.email}</span>
          </div>
        </div>
        
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {users.map(u => (
            <div 
              key={u.id} 
              onClick={() => setSelectedUser(u)}
              style={{
                padding: '1rem 1.5rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '1rem',
                backgroundColor: selectedUser?.id === u.id ? 'rgba(99, 102, 241, 0.1)' : 'transparent',
                borderLeft: selectedUser?.id === u.id ? '3px solid var(--primary-color)' : '3px solid transparent',
                transition: 'all 0.2s'
              }}
            >
              <span className="status-indicator" style={{ backgroundColor: u.status === 'online' ? '#22c55e' : '#94a3b8', boxShadow: u.status === 'online' ? '0 0 10px #22c55e' : 'none' }}></span>
              <div style={{ overflow: 'hidden' }}>
                <div style={{ fontSize: '0.875rem', fontWeight: 500, whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{u.email}</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{u.status}</div>
              </div>
            </div>
          ))}
          {users.length === 0 && <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.875rem' }}>No other users registered.</div>}
        </div>
        
        <div style={{ padding: '1rem', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
          <button onClick={handleSignOut} className="btn-outline" style={{ width: '100%' }} disabled={loading}>
            Sign Out
          </button>
        </div>
      </div>
      
      {/* Chat Area */}
      <div className="chat-area" style={{ flex: 1, display: 'flex', flexDirection: 'column', backgroundColor: 'var(--bg-color)', position: 'relative' }}>
        
        {/* INCOMING CALL MODAL */}
        {receivingCall && !callAccepted ? (
            <div style={{ position: 'absolute', top: 20, left: '50%', transform: 'translateX(-50%)', backgroundColor: 'var(--surface-color)', padding: '1.5rem', borderRadius: '1rem', boxShadow: '0 10px 25px rgba(0,0,0,0.5)', zIndex: 100, border: '1px solid var(--primary-color)', textAlign: 'center' }}>
                <h3 style={{ margin: '0 0 1rem 0' }}>Incoming Voice Call...</h3>
                <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
                    <button onClick={answerCall} className="btn" style={{ backgroundColor: '#22c55e' }}>Accept</button>
                    <button onClick={() => {
                        setReceivingCall(false);
                        ws.current.send(JSON.stringify({ type: 'call-rejected', receiver_id: callerInfo.caller_id }));
                        setCallerInfo(null);
                    }} className="btn" style={{ backgroundColor: '#ef4444' }}>Reject</button>
                </div>
            </div>
        ) : null}


        {selectedUser ? (
          <>
            {/* Chat header */}
            <div style={{ padding: '1.5rem', borderBottom: '1px solid rgba(255,255,255,0.1)', backgroundColor: 'var(--surface-color)', display: 'flex', alignItems: 'center', gap: '1rem', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                  <span className="status-indicator" style={{ backgroundColor: selectedUser.status === 'online' ? '#22c55e' : '#94a3b8', boxShadow: selectedUser.status === 'online' ? '0 0 10px #22c55e' : 'none' }}></span>
                  <h3 style={{ margin: 0 }}>{selectedUser.email}</h3>
              </div>
              
              <div>
                  {callAccepted && (callerInfo?.caller_id === selectedUser.id || !callerInfo) ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                          <div style={{ fontSize: '0.75rem', display: 'flex', gap: '0.75rem', color: '#60a5fa', backgroundColor: 'rgba(96, 165, 250, 0.1)', padding: '0.5rem', borderRadius: '0.5rem' }}>
                              <span title="Round Trip Time">⏱ {metrics.latency}ms</span>
                              <span title="Jitter">🌊 {metrics.jitter}ms</span>
                              <span title="Packet Loss">❌ {metrics.packetLoss}</span>
                          </div>
                          <button className="btn" onClick={() => endCall(true)} style={{ backgroundColor: '#ef4444', padding: '0.5rem 1rem', width: 'auto' }}>End Call</button>
                      </div>
                  ) : (
                      <button className="btn" onClick={() => callUser(selectedUser.id)} style={{ padding: '0.5rem 1rem', width: 'auto', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          📞 Voice Call
                      </button>
                  )}
              </div>
            </div>
            
            <div style={{ flex: 1, overflowY: 'auto', padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {decryptedMessages.map((msg, idx) => {
                const isMine = msg.sender_id === session.user.id;
                
                let content = msg.message;
                if (content.startsWith('[IMAGE]')) {
                   const url = content.substring(7);
                   // Download handler: fetches the image as a blob and triggers a real file download
                   const handleDownload = async () => {
                     try {
                       const res = await fetch(url);
                       const blob = await res.blob();
                       const blobUrl = URL.createObjectURL(blob);
                       const link = document.createElement('a');
                       link.href = blobUrl;
                       link.download = url.split('/').pop() || 'image';
                       document.body.appendChild(link);
                       link.click();
                       document.body.removeChild(link);
                       URL.revokeObjectURL(blobUrl);
                     } catch (err) {
                       console.error('Download failed:', err);
                     }
                   };
                   content = (
                     <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                       <img src={url} alt="attachment" style={{ maxWidth: '100%', borderRadius: '0.5rem', maxHeight: '250px' }} />
                       <button 
                         onClick={handleDownload}
                         style={{ fontSize: '0.75rem', color: '#60a5fa', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: 0 }}
                       >
                         ⬇️ Download Image
                       </button>
                     </div>
                   );
                } else if (content.startsWith('[AUDIO]')) {
                   const url = content.substring(7);
                   content = <audio src={url} controls style={{ maxWidth: '200px' }} />;
                }

                return (
                  <div key={idx} style={{ 
                      alignSelf: isMine ? 'flex-end' : 'flex-start', 
                      maxWidth: '70%',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: isMine ? 'flex-end' : 'flex-start',
                      gap: '0.25rem'
                  }}>
                    <div style={{
                      backgroundColor: isMine ? 'var(--primary-color)' : 'var(--surface-color)',
                      padding: '0.75rem 1rem',
                      borderRadius: isMine ? '1rem 1rem 0 1rem' : '1rem 1rem 1rem 0',
                      border: isMine ? 'none' : '1px solid rgba(255,255,255,0.1)',
                      color: isMine ? 'white' : 'var(--text-color)',
                      wordBreak: 'break-word',
                      position: 'relative'
                    }}>
                      {content}
                    </div>
                    {isMine && (
                       <button 
                         onClick={() => handleDeleteMessage(msg.id, msg.message)}
                         style={{ 
                            background: 'transparent', 
                            border: 'none', 
                            color: '#ef4444', 
                            fontSize: '0.75rem', 
                            cursor: 'pointer',
                            padding: '0 0.5rem',
                            opacity: 0.8
                         }}
                         title="Delete for everyone"
                       >
                         🗑️ Delete
                       </button>
                    )}
                  </div>
                );
              })}
            </div>
            
            {/* Input area */}
            <div style={{ padding: '1.5rem', borderTop: '1px solid rgba(255,255,255,0.1)', backgroundColor: 'var(--surface-color)' }}>
              
              {/* Encryption status warning — shown when keys are not ready */}
              {!sharedSecret && (
                <div style={{
                  padding: '0.5rem 1rem',
                  marginBottom: '0.75rem',
                  borderRadius: '0.5rem',
                  backgroundColor: 'rgba(239, 68, 68, 0.1)',
                  border: '1px solid rgba(239, 68, 68, 0.3)',
                  fontSize: '0.8rem',
                  color: '#fca5a5'
                }}>
                  ⚠️ <strong>Encryption not ready.</strong> Run this SQL in Supabase then both users <strong>Sign Out → Sign In</strong>:<br/>
                  <code style={{ fontSize: '0.75rem', color: '#f87171' }}>ALTER TABLE public.users ADD COLUMN IF NOT EXISTS public_key text;</code>
                </div>
              )}

              {showEmojis && (
                <div style={{ padding: '0.5rem', display: 'flex', gap: '0.5rem', backgroundColor: 'rgba(0,0,0,0.2)', borderRadius: '0.5rem', marginBottom: '0.5rem', overflowX: 'auto' }}>
                  {EMOJIS.map(e => (
                    <span key={e} style={{ cursor: 'pointer', fontSize: '1.25rem' }} onClick={() => setMessageText(prev => prev + e)}>{e}</span>
                  ))}
                </div>
              )}
              
              <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                 <button onClick={() => setShowEmojis(!showEmojis)} className="btn-outline" style={{ padding: '0.5rem', borderRadius: '50%' }}>😀</button>
                 <button onClick={() => fileInputRef.current.click()} className="btn-outline" style={{ padding: '0.5rem', borderRadius: '50%' }}>📷</button>
                 <button onClick={toggleRecording} className="btn-outline" style={{ padding: '0.5rem', borderRadius: '50%', backgroundColor: isRecording ? '#ef4444' : 'transparent', color: isRecording ? 'white' : 'inherit' }}>🎤</button>
                 {uploadingMedia && <span style={{ fontSize: '0.8rem', color: 'var(--primary-color)', alignSelf: 'center' }}>Uploading...</span>}
              </div>

              <input type="file" accept="image/*" ref={fileInputRef} style={{ display: 'none' }} onChange={handleImageUpload} />

              <form onSubmit={handleSendMessage} style={{ display: 'flex', gap: '1rem' }}>
                <input 
                  type="text" 
                  value={messageText}
                  onChange={(e) => setMessageText(e.target.value)}
                  placeholder={isRecording ? "Recording audio..." : "Type a message..."}
                  disabled={isRecording}
                  style={{
                    flex: 1,
                    padding: '0.75rem 1rem',
                    borderRadius: '0.5rem',
                    backgroundColor: 'rgba(15, 23, 42, 0.5)',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    color: 'var(--text-color)',
                    outline: 'none'
                  }}
                />
                <button type="submit" className="btn" style={{ width: 'auto', padding: '0 2rem' }} disabled={isRecording}>Send</button>
              </form>
            </div>
          </>
        ) : (
          <div style={{ flex: 1, display: 'flex', justifyContent: 'center', alignItems: 'center', color: 'var(--text-muted)' }}>
            Select a user to start chatting or calling
          </div>
        )}
      </div>
    </div>
  );
}
