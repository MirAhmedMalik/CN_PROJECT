import os
import json
import base64
from typing import Dict
from fastapi import FastAPI, Depends, HTTPException, status, WebSocket, WebSocketDisconnect, Query
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from fastapi.middleware.cors import CORSMiddleware
from supabase import create_client, Client
from dotenv import load_dotenv

# Load environment variables
load_dotenv()

url: str = os.getenv("SUPABASE_URL", "")
key: str = os.getenv("SUPABASE_KEY", "")

# Initialize FastAPI App
app = FastAPI(title="ChatNet API")

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Adjust in production securely
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class ConnectionManager:
    def __init__(self):
        self.active_connections: Dict[str, WebSocket] = {}

    async def connect(self, websocket: WebSocket, user_id: str):
        self.active_connections[user_id] = websocket

    def disconnect(self, user_id: str):
        if user_id in self.active_connections:
            del self.active_connections[user_id]

    async def send_personal_message(self, message: str, receiver_id: str):
        if receiver_id in self.active_connections:
            await self.active_connections[receiver_id].send_text(message)

manager = ConnectionManager()

# Initialize Supabase client
if url and key:
    supabase: Client = create_client(url, key)
else:
    supabase = None

# Security scheme
security = HTTPBearer()

async def get_current_user(credentials: HTTPAuthorizationCredentials = Depends(security)):
    token = credentials.credentials
    if not supabase:
        raise HTTPException(status_code=500, detail="Database missing")
    try:
        user_res = supabase.auth.get_user(token)
        if not user_res or not user_res.user:
            raise HTTPException(status_code=401, detail="Invalid token")
        return user_res.user
    except Exception as e:
        raise HTTPException(status_code=401, detail=str(e))

@app.get("/")
def read_root():
    return {"message": "Welcome to ChatNet API"}

@app.get("/api/health")
def health_check():
    return {
        "status": "healthy",
        "supabase_connected": supabase is not None
    }

@app.get("/api/users")
def get_users(current_user = Depends(get_current_user)):
    """Retrieve all users"""
    if not supabase:
        raise HTTPException(status_code=500, detail="Database connection missing.")
    response = supabase.table("users").select("*").execute()
    return response.data

@app.put("/api/users/{user_id}/status")
def update_user_status(user_id: str, is_online: bool, current_user = Depends(get_current_user)):
    """Update online status for a user"""
    if current_user.id != user_id:
        raise HTTPException(status_code=401, detail="Unauthorized")
    if not supabase:
        raise HTTPException(status_code=500, detail="Database connection missing.")
    status_str = "online" if is_online else "offline"
    response = supabase.table("users").update({"status": status_str}).eq("id", user_id).execute()
    return response.data

@app.websocket("/ws/{user_id}")
async def websocket_endpoint(websocket: WebSocket, user_id: str, token: str = Query(...)):
    await websocket.accept()
    if not supabase:
        await websocket.close(code=status.WS_1011_INTERNAL_ERROR)
        return
        
    try:
        payload_b64 = token.split(".")[1]
        padded = payload_b64 + "=" * ((4 - len(payload_b64) % 4) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded).decode())
        if payload.get("sub") != user_id:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return
    except Exception as e:
        print(f"WS Auth Error: {e}")
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await manager.connect(websocket, user_id)
    if supabase:
        try:
            supabase.table("users").update({"status": "online"}).eq("id", user_id).execute()
        except Exception:
            pass
        
    try:
        while True:
            data = await websocket.receive_json()
            msg_type = data.get("type", "chat")
            receiver_id = data.get("receiver_id")
            
            if receiver_id:
                if msg_type == "chat":
                    message_text = data.get("message")
                    if message_text and supabase:
                        try:
                            supabase.table("messages").insert({
                                "sender_id": user_id,
                                "receiver_id": receiver_id,
                                "message": message_text
                            }).execute()
                        except Exception:
                            pass
                    
                    payload = json.dumps({
                        "type": "chat",
                        "sender_id": user_id,
                        "receiver_id": receiver_id,
                        "message": message_text
                    })
                    if receiver_id != user_id:
                        await manager.send_personal_message(payload, receiver_id)
                    await manager.send_personal_message(payload, user_id)
                else:
                    # WebRTC signaling payload
                    data["sender_id"] = user_id
                    payload = json.dumps(data)
                    await manager.send_personal_message(payload, receiver_id)
                
    except WebSocketDisconnect:
        manager.disconnect(user_id)
        if supabase:
            try:
                supabase.table("users").update({"status": "offline"}).eq("id", user_id).execute()
            except Exception:
                pass

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
