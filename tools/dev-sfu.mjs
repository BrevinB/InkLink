// Local stand-in for Cloudflare's Realtime SFU, which has no offline version. Implements the handful
// of endpoints in apps/server/src/sfu.ts using WebRTC in a headless Chromium page. Good for
// development and browser tests: it re-encodes, and doesn't do simulcast. Started by `npm run dev`.
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const PORT = 8790; // see sfuConfig()
const vars = new URL('../apps/server/.dev.vars', import.meta.url);
if (existsSync(vars) && /^SFU_APP_ID=\S/m.test(readFileSync(vars, 'utf8'))) {
  console.log('Using the real Cloudflare SFU from .dev.vars');
  process.exit(0);
}

const browser = await chromium.launch({
  args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--autoplay-policy=no-user-gesture-required'],
});
browser.on('disconnected', () => process.exit()); // Ctrl+C closes the browser first
const page = await browser.newPage();
await page.evaluate(() => {
  const sessions = new Map();
  let next = 0;
  const gathered = (pc) =>
    pc.iceGatheringState === 'complete' ||
    new Promise((r) => {
      setTimeout(r, 1000);
      pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r();
    });
  const local = async (pc, type) => {
    await pc.setLocalDescription();
    await gathered(pc);
    return { type, sdp: pc.localDescription.sdp };
  };
  // Chromium won't relay a remote audio track directly, so pass it through Web Audio.
  const audio = new AudioContext();
  const relay = (track) => {
    if (track.kind === 'video') return track;
    const stream = new MediaStream([track]);
    const el = new Audio();
    el.muted = true;
    el.srcObject = stream; // remote audio only flows while something is playing it
    void el.play();
    const out = audio.createMediaStreamDestination();
    audio.createMediaStreamSource(stream).connect(out);
    return out.stream.getAudioTracks()[0];
  };
  window.sfu = async (id, action, body) => {
    if (action === 'new') {
      const sessionId = `dev${++next}${Math.random().toString(36).slice(2)}`;
      sessions.set(sessionId, { pc: new RTCPeerConnection(), published: {} });
      return { sessionId };
    }
    const session = sessions.get(id);
    if (!session) return { errorCode: 'session_error', errorDescription: 'No such session' };
    const { pc, published } = session;
    const byMid = (mid) => pc.getTransceivers().find((t) => t.mid === mid);

    if (action === 'renegotiate') {
      await pc.setRemoteDescription(body.sessionDescription);
      return {};
    }
    if (action === 'tracks/close') {
      for (const { mid } of body.tracks) await byMid(mid)?.sender.replaceTrack(null);
      return { tracks: body.tracks };
    }
    if (body.sessionDescription) {
      await pc.setRemoteDescription(body.sessionDescription);
      for (const t of body.tracks) published[t.trackName] = relay(byMid(t.mid).receiver.track);
      return { tracks: body.tracks, sessionDescription: await local(pc, 'answer') };
    }
    const added = body.tracks.map((t) => {
      const publisher = sessions.get(t.sessionId);
      const track = publisher?.published[t.trackName];
      if (!track || publisher.pc.connectionState !== 'connected') return null;
      const video = track.kind === 'video';
      return pc.addTransceiver(track.clone(), {
        direction: 'sendonly',
        sendEncodings: video ? [{ maxBitrate: 8_000_000 }] : undefined,
      });
    });
    const offer = added.some(Boolean) ? await local(pc, 'offer') : undefined;
    return {
      sessionDescription: offer,
      tracks: added.map((t) => (t ? { mid: t.mid } : { errorCode: 'not_found_track_error' })),
    };
  };
});

createServer(async (req, res) => {
  const [, id, action] =
    /^\/v1\/apps\/dev\/sessions\/(?:([^/]+)\/)?(new|renegotiate|tracks\/new|tracks\/close)$/.exec(
      req.url ?? '',
    ) ?? [];
  let status = 404;
  let result = { errorCode: 'not_found' };
  if (action) {
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const args = [id, action, text ? JSON.parse(text) : null];
      result = await page.evaluate((a) => window.sfu(...a), args);
      status = result.errorCode ? 410 : 200;
    } catch (err) {
      status = 500;
      result = { errorCode: 'internal_error', errorDescription: String(err) };
    }
  }
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(result));
}).listen(PORT, '127.0.0.1', () => console.log(`Local video stand-in on :${PORT}`));
