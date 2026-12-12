'use client';

import { useEffect, useRef } from 'react';

interface VoiceAgentProps {
  isListening: boolean;
  setIsListening: (listening: boolean) => void;
  onScriptUpdate: (transcript: string) => void;
}

// The realtime session is already the speaker. Only its completed transcript
// goes into the document, once. Never send a permanent key to the browser.
export default function VoiceAgent({ isListening, setIsListening, onScriptUpdate }: VoiceAgentProps) {
  const receive = useRef(onScriptUpdate);
  useEffect(() => { receive.current = onScriptUpdate; }, [onScriptUpdate]);

  useEffect(() => {
    if (!isListening) return;
    const controller = new AbortController();
    const { signal } = controller;
    const playback = new Audio();
    playback.autoplay = true;
    const delivered = new Set<string>();
    let peer: RTCPeerConnection | undefined;
    let input: MediaStream | undefined;

    function disconnect() {
      controller.abort();
      input?.getTracks().forEach(track => track.stop());
      playback.pause();
      playback.srcObject = null;
      peer?.close();
    }
    function failed() {
      if (signal.aborted) return;
      disconnect();
      setIsListening(false);
      alert('Voice disconnected. Check microphone permissions and workspace configuration.');
    }

    async function connect() {
      const session = await fetch('/api/session', { method: 'POST', signal });
      if (!session.ok) throw new Error();
      const token = (await session.json()).client_secret?.value;
      if (!token || signal.aborted) throw new Error();
      input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (signal.aborted) return disconnect();

      const connection = new RTCPeerConnection();
      peer = connection;
      connection.addTrack(input.getAudioTracks()[0], input);
      connection.ontrack = event => { playback.srcObject = event.streams[0]; };
      connection.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(connection.connectionState)) failed();
      };
      const events = connection.createDataChannel('oai-events');
      events.onopen = () => events.send(JSON.stringify({
        type: 'session.update',
        session: {
          modalities: ['text', 'audio'], voice: 'verse',
          instructions: 'Help write and edit a video script. Return the finished passage for insertion into the document.',
          input_audio_transcription: { model: 'whisper-1' },
          turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500 },
        },
      }));
      events.onmessage = event => {
        if (signal.aborted) return;
        try {
          const message = JSON.parse(event.data);
          if (message.type === 'error') return failed();
          if (message.type !== 'response.audio_transcript.done' || typeof message.transcript !== 'string') return;
          const key = message.item_id || message.event_id;
          if (!key || delivered.has(key)) return;
          delivered.add(key);
          receive.current(message.transcript);
        } catch { failed(); }
      };
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      const answer = await fetch('https://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview-2025-06-03', {
        method: 'POST', signal, body: offer.sdp,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/sdp' },
      });
      if (!answer.ok) throw new Error();
      await connection.setRemoteDescription({ type: 'answer', sdp: await answer.text() });
    }

    void connect().catch(failed);
    return disconnect;
  }, [isListening, setIsListening]);

  return null;
}
