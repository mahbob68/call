export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // اتصال WebSocket به اتاق تماس
    if (url.pathname === "/ws") {
      const roomName = (url.searchParams.get("room") || "default").slice(0, 64);
      const id = env.CALL_ROOM.idFromName(roomName);
      const room = env.CALL_ROOM.get(id);
      return room.fetch(request);
    }

    // سرو کردن صفحه رابط کاربری تماس
    return new Response(HTML_PAGE, {
      headers: { "Content-Type": "text/html; charset=UTF-8" },
    });
  },
};

export class CallRoom {
  constructor(state) {
    this.state = state;
    this.sessions = new Set();
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }

    if (this.sessions.size >= 2) {
      return new Response("Room is full", { status: 403 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    this.sessions.add(server);

    // اگر نفر دوم وارد شد، به نفر اول خبر بده تا Offer بسازد
    if (this.sessions.size === 2) {
      for (const peer of this.sessions) {
        if (peer !== server) {
          peer.send(JSON.stringify({ type: "peer-joined" }));
        }
      }
    }

    server.addEventListener("message", (event) => {
      for (const peer of this.sessions) {
        if (peer !== server && peer.readyState === 1) {
          peer.send(event.data);
        }
      }
    });

    const cleanup = () => {
      this.sessions.delete(server);
      for (const peer of this.sessions) {
        if (peer.readyState === 1) {
          peer.send(JSON.stringify({ type: "peer-left" }));
        }
      }
    };

    server.addEventListener("close", cleanup);
    server.addEventListener("error", cleanup);

    return new Response(null, { status: 101, webSocket: client });
  }
}

const HTML_PAGE = `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>تماس صوتی و تصویری</title>
<style>
  * { box-sizing: border-box; font-family: Tahoma, sans-serif; }
  body { margin: 0; background: #111; color: #fff; display: flex; flex-direction: column; height: 100dvh; overflow: hidden; }
  .top-bar { padding: 10px; background: #1e1e1e; display: flex; gap: 8px; flex-wrap: wrap; align-items: center; justify-content: center; }
  input { padding: 8px 12px; border-radius: 6px; border: 1px solid #444; background: #2a2a2a; color: #fff; width: 170px; }
  button { padding: 8px 14px; border: none; border-radius: 6px; cursor: pointer; font-weight: bold; }
  .btn-join { background: #1e6b4f; color: #fff; }
  .btn-copy { background: #444; color: #fff; }
  .btn-danger { background: #b83227; color: #fff; }
  .btn-toggle { background: #333; color: #fff; }
  .btn-toggle.off { background: #b83227; }
  #status { font-size: 13px; color: #aaa; text-align: center; padding: 6px; }
  .videos { flex: 1; position: relative; display: flex; align-items: center; justify-content: center; overflow: hidden; }
  #remoteVideo { width: 100%; height: 100%; object-fit: cover; background: #000; }
  #localVideo { position: absolute; bottom: 14px; left: 14px; width: 120px; height: 165px; object-fit: cover; border-radius: 10px; border: 2px solid #fff; background: #222; }
  .controls { padding: 12px; background: #1e1e1e; display: flex; gap: 8px; justify-content: center; }
</style>
</head>
<body>

<div class="top-bar">
  <input id="roomInput" placeholder="نام اتاق (مثلاً room1)">
  <button class="btn-join" onclick="joinRoom()">شروع / ورود</button>
  <button class="btn-copy" onclick="copyLink()">کپی لینک اتاق</button>
</div>
<div id="status">نام اتاق را وارد کنید و روی شروع بزنید.</div>

<div class="videos">
  <video id="remoteVideo" autoplay playsinline></video>
  <video id="localVideo" autoplay playsinline muted></video>
</div>

<div class="controls">
  <button id="micBtn" class="btn-toggle" onclick="toggleMic()">میکروفون: روشن</button>
  <button id="camBtn" class="btn-toggle" onclick="toggleCam()">دوربین: روشن</button>
  <button class="btn-danger" onclick="hangUp()">قطع تماس</button>
</div>

<script>
const iceConfig = {
  iceServers: [
    { urls: "stun:stun.cloudflare.com:3478" },
    { urls: "stun:stun.l.google.com:19302" }
  ]
};

let ws, pc, localStream;
const roomInput = document.getElementById("roomInput");
const statusEl = document.getElementById("status");
const localVideo = document.getElementById("localVideo");
const remoteVideo = document.getElementById("remoteVideo");

const params = new URLSearchParams(location.search);
if (params.get("room")) roomInput.value = params.get("room");

async function joinRoom() {
  const room = roomInput.value.trim() || "room1";
  history.replaceState(null, "", "?room=" + encodeURIComponent(room));
  statusEl.textContent = "در حال دریافت دسترسی دوربین و میکروفون...";

  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user" },
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });
    localVideo.srcObject = localStream;
  } catch (err) {
    statusEl.textContent = "خطا در دسترسی به دوربین/میکروفون: " + err.message;
    return;
  }

  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(proto + "//" + location.host + "/ws?room=" + encodeURIComponent(room));

  ws.onopen = () => statusEl.textContent = "منتظر ورود طرف مقابل به اتاق «" + room + "»...";
  ws.onclose = () => statusEl.textContent = "اتصال قطع شد.";

  ws.onmessage = async (event) => {
    const msg = JSON.parse(event.data);

    if (msg.type === "peer-joined") {
      statusEl.textContent = "طرف مقابل وارد شد، در حال برقراری تماس...";
      createPeerConnection();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      ws.send(JSON.stringify({ type: "offer", sdp: offer }));
    } else if (msg.type === "offer") {
      statusEl.textContent = "در حال پاسخ به تماس...";
      createPeerConnection();
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      ws.send(JSON.stringify({ type: "answer", sdp: answer }));
    } else if (msg.type === "answer") {
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
    } else if (msg.type === "ice" && pc) {
      await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
    } else if (msg.type === "peer-left") {
      statusEl.textContent = "طرف مقابل از اتاق خارج شد.";
      if (pc) { pc.close(); pc = null; }
      remoteVideo.srcObject = null;
    }
  };
}

function createPeerConnection() {
  if (pc) pc.close();
  pc = new RTCPeerConnection(iceConfig);

  localStream.getTracks().forEach(track => pc.addTrack(track, localStream));

  pc.ontrack = (event) => {
    if (remoteVideo.srcObject !== event.streams[0]) {
      remoteVideo.srcObject = event.streams[0];
    }
    remoteVideo.muted = false;
    remoteVideo.volume = 1;
    remoteVideo.play().catch(() => {});
    statusEl.textContent = "تماس برقرار شد.";
  };

  pc.onicecandidate = (event) => {
    if (event.candidate && ws?.readyState === 1) {
      ws.send(JSON.stringify({ type: "ice", candidate: event.candidate }));
    }
  };
}

function toggleMic() {
  if (!localStream) return;
  const track = localStream.getAudioTracks()[0];
  track.enabled = !track.enabled;
  const btn = document.getElementById("micBtn");
  btn.textContent = track.enabled ? "میکروفون: روشن" : "میکروفون: خاموش";
  btn.classList.toggle("off", !track.enabled);
}

function toggleCam() {
  if (!localStream) return;
  const track = localStream.getVideoTracks()[0];
  track.enabled = !track.enabled;
  const btn = document.getElementById("camBtn");
  btn.textContent = track.enabled ? "دوربین: روشن" : "دوربین: خاموش";
  btn.classList.toggle("off", !track.enabled);
}

function hangUp() {
  if (pc) { pc.close(); pc = null; }
  if (ws) { ws.close(); ws = null; }
  if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  localVideo.srcObject = null;
  remoteVideo.srcObject = null;
  statusEl.textContent = "تماس قطع شد.";
}

function copyLink() {
  const room = roomInput.value.trim() || "room1";
  const url = location.origin + "/?room=" + encodeURIComponent(room);
  navigator.clipboard.writeText(url).then(() => alert("لینک اتاق کپی شد:\\n" + url));
}
</script>
</body>
</html>`;
