import React, { useState, useRef, useEffect, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Cast,
  LogOut,
  SendHorizontal,
  SwitchCamera,
  Snowflake,
  MoonStar,
  Film,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Cookie,
  Users,
  Volume2,
  RefreshCw,
} from 'lucide-react';
import Snowfall from './Snowfall';

const ROOM_ID = 'main-room';
const TWENTY_MINUTES_SECONDS = 20 * 60;
const COOKIES_PER_SESSION = 5;

// За потреби додай свій TURN-сервер (наприклад, Metered / Cloudflare Calls)
const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

export default function Room({
  user,
  theme = 'default',
  setTheme,
  cookies = 0,
  onEarnCookies,
  onLeave,
}) {
  const [isMicOn, setIsMicOn] = useState(false);
  const [isCamOn, setIsCamOn] = useState(false);
  const [facingMode, setFacingMode] = useState('user');
  const [localStream, setLocalStream] = useState(null);
  const [screenStream, setScreenStream] = useState(null);
  const [remoteScreenStream, setRemoteScreenStream] = useState(null);
  const [remoteCamStream, setRemoteCamStream] = useState(null);
  const [needsAudioUnlock, setNeedsAudioUnlock] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showPiPCamera, setShowPiPCamera] = useState(true);
  const [secondsWatched, setSecondsWatched] = useState(0);
  const [messages, setMessages] = useState([]);
  const [newMessage, setNewMessage] = useState('');
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [isChannelReady, setIsChannelReady] = useState(false);
  const [iceState, setIceState] = useState('idle');
  const [mediaError, setMediaError] = useState('');

  const remoteAudioRef = useRef(null);
  const screenStageRef = useRef(null);
  const chatEndRef = useRef(null);

  const channelRef = useRef(null);
  const peersRef = useRef({});
  const makingOfferRef = useRef({});
  const pendingIceRef = useRef({});
  const trackRoleRef = useRef(new WeakMap());

  const camTrackRef = useRef(null);
  const micTrackRef = useRef(null);
  const screenTrackRef = useRef(null);

  const remoteScreenStreamIdRef = useRef({});
  const remoteStreamsByPeerRef = useRef({});
  const remoteAudioStreamRef = useRef(new MediaStream());

  const isChristmas = theme === 'christmas';
  const activeScreenStream = screenStream || remoteScreenStream;

  // Callback-рефи для гарантованого прив'язування srcObject після рендеру
  const bindVideoEl = useCallback((el, stream, muted = false) => {
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream || null;
    }
    if (stream) {
      el.muted = muted;
      el.play().catch(() => {});
    }
  }, []);

  // Таймер печеньок
  useEffect(() => {
    const interval = setInterval(() => {
      setSecondsWatched((prev) => {
        const next = prev + 1;
        if (next >= TWENTY_MINUTES_SECONDS) {
          onEarnCookies?.(COOKIES_PER_SESSION);
          return 0;
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [onEarnCookies]);

  const remainingSeconds = TWENTY_MINUTES_SECONDS - secondsWatched;
  const minsLeft = Math.floor(remainingSeconds / 60);
  const secsLeft = remainingSeconds % 60;

  const canShareScreen =
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function';

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  // Історія чату
  useEffect(() => {
    const loadMessages = async () => {
      const { data, error } = await supabase
        .from('room_messages')
        .select('*')
        .eq('room_id', ROOM_ID)
        .order('created_at', { ascending: true })
        .limit(100);

      if (!error && data) {
        setMessages(
          data.map((m) => ({
            id: m.id,
            sender: m.sender_name,
            userId: m.user_id,
            text: m.text,
            createdAt: m.created_at,
          }))
        );
      }
    };
    loadMessages();
  }, []);

  const rebuildLocalStream = useCallback(() => {
    const tracks = [];
    if (camTrackRef.current && camTrackRef.current.readyState === 'live') {
      tracks.push(camTrackRef.current);
    }
    if (micTrackRef.current && micTrackRef.current.readyState === 'live') {
      tracks.push(micTrackRef.current);
    }
    const next = tracks.length ? new MediaStream(tracks) : null;
    setLocalStream(next);
    return next;
  }, []);

  const syncRemoteVideoViews = useCallback((peerId) => {
    const map = remoteStreamsByPeerRef.current[peerId];
    if (!map) return;

    const screenId = remoteScreenStreamIdRef.current[peerId];
    const allStreams = Array.from(map.values()).filter((s) =>
      s.getVideoTracks().some((t) => t.readyState === 'live')
    );

    if (allStreams.length === 0) {
      setRemoteScreenStream(null);
      setRemoteCamStream(null);
      return;
    }

    let screenCandidate = screenId ? map.get(screenId) || null : null;
    if (!screenCandidate) {
      screenCandidate =
        allStreams.find((s) => {
          const vt = s.getVideoTracks()[0];
          const settings = vt?.getSettings?.() || {};
          const lbl = (vt?.label || '').toLowerCase();
          return (
            lbl.includes('screen') ||
            lbl.includes('window') ||
            lbl.includes('tab') ||
            (settings.width && settings.height && settings.width / settings.height > 1.75)
          );
        }) || null;
    }

    if (screenCandidate) {
      setRemoteScreenStream(screenCandidate);
      setRemoteCamStream(allStreams.find((s) => s.id !== screenCandidate.id) || null);
    } else {
      setRemoteScreenStream(null);
      setRemoteCamStream(allStreams[allStreams.length - 1]);
    }
  }, []);

  const broadcastMediaState = useCallback(
    (payload) => {
      channelRef.current?.send({
        type: 'broadcast',
        event: 'media-state',
        payload: { from: user.id, ...payload },
      });
    },
    [user.id]
  );

  const negotiatePeer = useCallback(
    async (peerId) => {
      const pc = peersRef.current[peerId];
      if (!pc || !channelRef.current) return;
      if (makingOfferRef.current[peerId]) return;
      if (pc.signalingState !== 'stable') return;

      makingOfferRef.current[peerId] = true;
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        channelRef.current.send({
          type: 'broadcast',
          event: 'webrtc-offer',
          payload: { from: user.id, to: peerId, offer: pc.localDescription },
        });
      } catch (err) {
        console.error('Negotiate error:', err);
      } finally {
        makingOfferRef.current[peerId] = false;
      }
    },
    [user.id]
  );

  const upsertTrackOnPeer = useCallback(async (pc, kind, track, stream, role) => {
    const senders = pc.getSenders();
    let sender = senders.find((s) => trackRoleRef.current.get(s) === role);

    if (!sender && track) {
      if (kind === 'audio') {
        sender = senders.find((s) => s.track?.kind === 'audio') || null;
      } else if (role === 'cam') {
        sender =
          senders.find(
            (s) => s.track?.kind === 'video' && trackRoleRef.current.get(s) !== 'screen'
          ) || null;
      }
    }

    if (sender) {
      await sender.replaceTrack(track || null);
      if (track) trackRoleRef.current.set(sender, role);
      else trackRoleRef.current.delete(sender);
      return false;
    }

    if (!track) return false;
    const targetStream = stream || new MediaStream([track]);
    const newSender = pc.addTrack(track, targetStream);
    trackRoleRef.current.set(newSender, role);
    return true;
  }, []);

  const syncTrackToAllPeers = useCallback(
    async (kind, track, stream, role) => {
      const peerIds = Object.keys(peersRef.current);
      for (const peerId of peerIds) {
        const pc = peersRef.current[peerId];
        if (!pc) continue;
        await upsertTrackOnPeer(pc, kind, track, stream, role);
        await negotiatePeer(peerId);
      }
    },
    [negotiatePeer, upsertTrackOnPeer]
  );

  const flushIceQueue = useCallback(async (peerId, pc) => {
    const queue = pendingIceRef.current[peerId] || [];
    pendingIceRef.current[peerId] = [];
    for (const candidate of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {}
    }
  }, []);

  const createPeer = useCallback(
    (peerId) => {
      if (peersRef.current[peerId]) return peersRef.current[peerId];

      const pc = new RTCPeerConnection(ICE_SERVERS);
      peersRef.current[peerId] = pc;
      remoteStreamsByPeerRef.current[peerId] = new Map();

      if (camTrackRef.current) {
        const sender = pc.addTrack(camTrackRef.current, new MediaStream([camTrackRef.current]));
        trackRoleRef.current.set(sender, 'cam');
      }
      if (micTrackRef.current) {
        const sender = pc.addTrack(micTrackRef.current, new MediaStream([micTrackRef.current]));
        trackRoleRef.current.set(sender, 'mic');
      }
      if (screenTrackRef.current) {
        const sender = pc.addTrack(screenTrackRef.current, new MediaStream([screenTrackRef.current]));
        trackRoleRef.current.set(sender, 'screen');
      }

      pc.oniceconnectionstatechange = () => {
        setIceState(pc.iceConnectionState);
      };

      pc.ontrack = (event) => {
        const { track, streams } = event;
        if (track.kind === 'audio') {
          remoteAudioStreamRef.current.getAudioTracks().forEach((t) => {
            if (t.id !== track.id) remoteAudioStreamRef.current.removeTrack(t);
          });
          remoteAudioStreamRef.current.addTrack(track);
          if (remoteAudioRef.current) {
            remoteAudioRef.current.srcObject = remoteAudioStreamRef.current;
            remoteAudioRef.current.muted = false;
            remoteAudioRef.current
              .play()
              .then(() => setNeedsAudioUnlock(false))
              .catch(() => setNeedsAudioUnlock(true));
          }
          return;
        }

        if (track.kind === 'video') {
          const stream = streams?.[0] || new MediaStream([track]);
          const map = remoteStreamsByPeerRef.current[peerId] || new Map();
          map.set(stream.id, stream);
          remoteStreamsByPeerRef.current[peerId] = map;

          track.onended = () => {
            map.delete(stream.id);
            syncRemoteVideoViews(peerId);
          };

          syncRemoteVideoViews(peerId);
        }
      };

      pc.onicecandidate = (event) => {
        if (event.candidate && channelRef.current) {
          channelRef.current.send({
            type: 'broadcast',
            event: 'webrtc-ice',
            payload: { from: user.id, to: peerId, candidate: event.candidate },
          });
        }
      };

      return pc;
    },
    [syncRemoteVideoViews, user.id]
  );

  // Realtime: Presence + Чат + WebRTC Signaling (з polite-rollback)
  useEffect(() => {
    const channel = supabase.channel(`room:${ROOM_ID}`, {
      config: {
        presence: { key: user.id },
        broadcast: { self: false },
      },
    });
    channelRef.current = channel;

    const syncPresence = () => {
      const state = channel.presenceState();
      const users = [];
      Object.values(state).forEach((entries) => {
        if (entries && entries.length > 0) users.push(entries[0]);
      });
      setOnlineUsers(users);
    };

    channel
      .on('presence', { event: 'sync' }, syncPresence)
      .on('presence', { event: 'join' }, async ({ key }) => {
        syncPresence();
        if (key === user.id) return;

        if (screenTrackRef.current) {
          broadcastMediaState({
            screenActive: true,
            screenStreamId: screenStreamRef.current?.id || null,
          });
        }

        createPeer(key);
        if (user.id < key) {
          await negotiatePeer(key);
        }
      })
      .on('presence', { event: 'leave' }, ({ key }) => {
        syncPresence();
        if (peersRef.current[key]) {
          peersRef.current[key].close();
          delete peersRef.current[key];
        }
        delete makingOfferRef.current[key];
        delete pendingIceRef.current[key];
        delete remoteStreamsByPeerRef.current[key];
        delete remoteScreenStreamIdRef.current[key];
        if (key !== user.id) {
          setRemoteCamStream(null);
          setRemoteScreenStream(null);
          setIceState('idle');
        }
      })
      .on('broadcast', { event: 'media-state' }, ({ payload }) => {
        const { from, screenActive, screenStreamId } = payload || {};
        if (!from || from === user.id) return;
        if (screenActive && screenStreamId) {
          remoteScreenStreamIdRef.current[from] = screenStreamId;
        } else {
          delete remoteScreenStreamIdRef.current[from];
        }
        syncRemoteVideoViews(from);
      })
      .on('broadcast', { event: 'webrtc-offer' }, async ({ payload }) => {
        const { from, to, offer } = payload || {};
        if (to !== user.id) return;
        const pc = createPeer(from);
        const polite = user.id > from;
        const offerCollision = makingOfferRef.current[from] || pc.signalingState !== 'stable';

        if (offerCollision && !polite) return;

        try {
          if (offerCollision) {
            await Promise.all([
              pc.setLocalDescription({ type: 'rollback' }),
              pc.setRemoteDescription(new RTCSessionDescription(offer)),
            ]);
          } else {
            await pc.setRemoteDescription(new RTCSessionDescription(offer));
          }

          await flushIceQueue(from, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          channel.send({
            type: 'broadcast',
            event: 'webrtc-answer',
            payload: { from: user.id, to: from, answer: pc.localDescription },
          });
        } catch (err) {
          console.error('Offer error:', err);
        }
      })
      .on('broadcast', { event: 'webrtc-answer' }, async ({ payload }) => {
        const { from, to, answer } = payload || {};
        if (to !== user.id) return;
        const pc = peersRef.current[from];
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(answer));
          await flushIceQueue(from, pc);
        } catch (err) {
          console.error('Answer error:', err);
        }
      })
      .on('broadcast', { event: 'webrtc-ice' }, async ({ payload }) => {
        const { from, to, candidate } = payload || {};
        if (to !== user.id || !candidate) return;
        const pc = peersRef.current[from];
        if (!pc || !pc.remoteDescription) {
          if (!pendingIceRef.current[from]) pendingIceRef.current[from] = [];
          pendingIceRef.current[from].push(candidate);
          return;
        }
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {}
      })
      .on('broadcast', { event: 'chat-message' }, ({ payload }) => {
        setMessages((prev) => {
          if (prev.some((m) => m.id === payload.id)) return prev;
          return [...prev, payload];
        });
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          setIsChannelReady(true);
          await channel.track({
            id: user.id,
            name: user.name,
            avatar: user.avatar || null,
          });
        }
      });

    return () => {
      Object.values(peersRef.current).forEach((pc) => pc.close());
      peersRef.current = {};
      camTrackRef.current?.stop();
      micTrackRef.current?.stop();
      screenTrackRef.current?.stop();
      supabase.removeChannel(channel);
      channelRef.current = null;
      setIsChannelReady(false);
    };
  }, [
    user.id,
    user.name,
    user.avatar,
    broadcastMediaState,
    createPeer,
    flushIceQueue,
    negotiatePeer,
    syncRemoteVideoViews,
  ]);

  const otherParticipant = onlineUsers.find((u) => u.id !== user.id) || null;

  const reconnectPeers = async () => {
    setMediaError('');
    const peerIds = onlineUsers.map((u) => u.id).filter((id) => id !== user.id);
    for (const peerId of peerIds) {
      if (peersRef.current[peerId]) {
        peersRef.current[peerId].close();
        delete peersRef.current[peerId];
      }
      createPeer(peerId);
      await negotiatePeer(peerId);
    }
  };

  const unlockAudio = () => {
    if (!remoteAudioRef.current) return;
    remoteAudioRef.current.srcObject = remoteAudioStreamRef.current;
    remoteAudioRef.current.muted = false;
    remoteAudioRef.current
      .play()
      .then(() => setNeedsAudioUnlock(false))
      .catch(() => {});
  };

  const toggleTheme = () => {
    if (!setTheme) return;
    setTheme(isChristmas ? 'default' : 'christmas');
  };

  const toggleFullscreen = async () => {
    const target = screenStageRef.current;
    if (!target) return;
    try {
      if (!document.fullscreenElement && !isFullscreen) {
        if (target.requestFullscreen) await target.requestFullscreen();
        else setIsFullscreen(true);
      } else {
        if (document.fullscreenElement && document.exitFullscreen) {
          await document.exitFullscreen();
        }
        setIsFullscreen(false);
      }
    } catch {
      setIsFullscreen((prev) => !prev);
    }
  };

  const toggleCamera = async (customFacingMode = facingMode) => {
    setMediaError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaError('Камера доступна лише по HTTPS.');
      return;
    }

    if (isCamOn && customFacingMode === facingMode) {
      camTrackRef.current?.stop();
      camTrackRef.current = null;
      setIsCamOn(false);
      rebuildLocalStream();
      await syncTrackToAllPeers('video', null, null, 'cam');
      return;
    }

    try {
      camTrackRef.current?.stop();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: customFacingMode },
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      camTrackRef.current = track;
      setFacingMode(customFacingMode);
      setIsCamOn(true);
      const nextStream = rebuildLocalStream();
      await syncTrackToAllPeers('video', track, nextStream || stream, 'cam');
    } catch (err) {
      setMediaError(`Не вдалося увімкнути камеру: ${err.message}`);
    }
  };

  const switchPhoneCamera = () => {
    const nextMode = facingMode === 'user' ? 'environment' : 'user';
    toggleCamera(nextMode);
  };

  const toggleMic = async () => {
    setMediaError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaError('Мікрофон доступний лише по HTTPS.');
      return;
    }

    if (isMicOn) {
      micTrackRef.current?.stop();
      micTrackRef.current = null;
      setIsMicOn(false);
      rebuildLocalStream();
      await syncTrackToAllPeers('audio', null, null, 'mic');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      const track = stream.getAudioTracks()[0];
      micTrackRef.current = track;
      setIsMicOn(true);
      const nextStream = rebuildLocalStream();
      await syncTrackToAllPeers('audio', track, nextStream || stream, 'mic');
    } catch (err) {
      setMediaError(`Не вдалося увімкнути мікрофон: ${err.message}`);
    }
  };

  const stopScreenShare = useCallback(async () => {
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    setScreenStream(null);
    setIsFullscreen(false);
    broadcastMediaState({ screenActive: false, screenStreamId: null });
    await syncTrackToAllPeers('video', null, null, 'screen');
  }, [broadcastMediaState, syncTrackToAllPeers]);

  const toggleScreenShare = async () => {
    setMediaError('');
    if (screenStream) {
      await stopScreenShare();
      return;
    }
    if (!canShareScreen) return;

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      track.onended = () => {
        stopScreenShare();
      };
      screenTrackRef.current = track;
      setScreenStream(stream);
      setShowPiPCamera(true);
      broadcastMediaState({ screenActive: true, screenStreamId: stream.id });
      await syncTrackToAllPeers('video', track, stream, 'screen');
    } catch (err) {
      setMediaError(`Трансляцію екрана не запущено: ${err.message}`);
    }
  };

  const handleSendMessage = async (e) => {
    e.preventDefault();
    const text = newMessage.trim();
    if (!text) return;

    const msgObj = {
      id: crypto.randomUUID(),
      sender: user.name,
      userId: user.id,
      text,
      createdAt: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, msgObj]);
    setNewMessage('');

    channelRef.current?.send({
      type: 'broadcast',
      event: 'chat-message',
      payload: msgObj,
    });

    await supabase.from('room_messages').insert({
      id: msgObj.id,
      room_id: ROOM_ID,
      user_id: user.id,
      sender_name: user.name,
      text: msgObj.text,
    });
  };

  const panelClass = isChristmas
    ? 'bg-red-950/70 border-red-300/25 backdrop-blur-md'
    : 'bg-slate-900/60 border-slate-800';

  const innerSurfaceClass = isChristmas
    ? 'bg-red-950/85 border-red-300/20'
    : 'bg-slate-950 border-slate-800';

  const primaryBtnClass = isChristmas
    ? 'bg-red-700 hover:bg-red-600 border-red-300/30 text-white shadow-lg shadow-red-950/40'
    : 'bg-indigo-600 hover:bg-indigo-500 border-indigo-500 text-white shadow-lg shadow-indigo-600/20';

  const idleBtnClass = isChristmas
    ? 'bg-red-950/70 border-red-300/20 text-red-100 hover:bg-red-900/70'
    : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800';

  return (
    <div
      className={`min-h-screen text-white p-4 flex flex-col lg:flex-row gap-4 relative transition-colors duration-300 ${
        isChristmas ? 'christmas-theme-bg' : 'bg-slate-950'
      }`}
    >
      {isChristmas && <Snowfall />}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* ЛІВА ЧАСТИНА */}
      <div className={`flex-1 flex flex-col justify-between border rounded-2xl p-4 relative z-10 ${panelClass}`}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center space-x-2 px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-300/30 text-amber-200 font-bold">
              <Cookie className="w-4 h-4" strokeWidth={2.2} />
              <span>{cookies} печеньок</span>
            </div>

            <div
              className={`inline-flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-medium ${
                isChannelReady
                  ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                  : 'bg-slate-800 border-slate-700 text-slate-400'
              }`}
            >
              <Users className="w-3.5 h-3.5" strokeWidth={2.2} />
              <span>В кімнаті: {onlineUsers.length || 1}</span>
            </div>

            <div className="inline-flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl border border-slate-700 bg-slate-900 text-[11px] text-slate-300">
              <span>P2P: {iceState}</span>
            </div>

            {otherParticipant && (iceState === 'failed' || iceState === 'disconnected' || iceState === 'new') && (
              <button
                type="button"
                onClick={reconnectPeers}
                className="press-btn inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 text-white text-[11px] font-medium"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Перепідключити медіа</span>
              </button>
            )}

            {needsAudioUnlock && (
              <button
                type="button"
                onClick={unlockAudio}
                className="press-btn inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-bold text-[11px]"
              >
                <Volume2 className="w-3.5 h-3.5" strokeWidth={2.4} />
                <span>Увімкнути звук</span>
              </button>
            )}
          </div>

          <div className="text-[11px] opacity-80">
            +5 печеньок через: <strong>{minsLeft}:{String(secsLeft).padStart(2, '0')}</strong>
          </div>
        </div>

        {mediaError && (
          <div className="mb-3 px-3 py-2 rounded-xl bg-red-950/80 border border-red-400/40 text-xs text-red-200">
            {mediaError}
          </div>
        )}

        <div
          ref={screenStageRef}
          className={`flex-1 border rounded-xl flex items-center justify-center relative overflow-hidden min-h-[360px] ${innerSurfaceClass} ${
            isFullscreen ? 'fixed inset-0 z-50 rounded-none min-h-screen border-0 bg-black' : ''
          }`}
        >
          {activeScreenStream ? (
            <>
              <video
                ref={(el) => bindVideoEl(el, activeScreenStream, Boolean(screenStream))}
                autoPlay
                playsInline
                className="w-full h-full object-contain"
              />

              <div className="absolute top-3 right-3 z-20 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowPiPCamera((prev) => !prev)}
                  className="press-btn px-3 py-2 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-white/15 text-xs font-medium text-white backdrop-blur-md inline-flex items-center space-x-1.5"
                >
                  <PictureInPicture2 className="w-4 h-4" strokeWidth={2.2} />
                  <span className="hidden sm:inline">{showPiPCamera ? 'Сховати камеру' : 'Камера'}</span>
                </button>

                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="press-btn p-2.5 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-white/15 text-white backdrop-blur-md"
                >
                  {isFullscreen ? <Minimize2 className="w-4 h-4" strokeWidth={2.2} /> : <Maximize2 className="w-4 h-4" strokeWidth={2.2} />}
                </button>
              </div>

              {showPiPCamera && (
                <div
                  style={{ width: 168, height: 104 }}
                  className={`absolute bottom-3 right-3 z-20 rounded-xl overflow-hidden border shadow-2xl flex items-center justify-center backdrop-blur-md ${
                    isChristmas ? 'bg-red-950/90 border-red-200/40' : 'bg-slate-900/95 border-indigo-400/35'
                  }`}
                >
                  {isCamOn ? (
                    <video
                      ref={(el) => bindVideoEl(el, localStream, true)}
                      autoPlay
                      playsInline
                      muted
                      className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
                    />
                  ) : user.avatar ? (
                    <img src={user.avatar} alt={user.name} style={{ width: 52, height: 52 }} className="rounded-full object-cover border-2 border-white/40" />
                  ) : (
                    <div style={{ width: 44, height: 44 }} className="rounded-full bg-indigo-600/30 flex items-center justify-center text-sm font-bold text-white">
                      {user.name?.[0]?.toUpperCase() || 'U'}
                    </div>
                  )}

                  <div className="absolute bottom-1.5 left-1.5 bg-black/75 px-2 py-0.5 rounded-md flex items-center space-x-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    <span className="text-[10px] font-medium text-white truncate max-w-[115px]">{user.name}</span>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="text-center p-6 max-w-md space-y-3">
              <div className={`w-16 h-16 rounded-2xl mx-auto flex items-center justify-center border ${isChristmas ? 'bg-red-900/45 border-red-300/25 text-red-200' : 'bg-slate-900 border-slate-800 text-indigo-400/80'}`}>
                <Film className="w-8 h-8" strokeWidth={2} />
              </div>
              <h3 className="text-lg font-bold text-white">Ніхто зараз не транслює екран</h3>
              {canShareScreen && (
                <button
                  onClick={toggleScreenShare}
                  className={`press-btn group mt-2 text-xs font-medium px-4 py-2.5 rounded-xl inline-flex items-center space-x-2 border ${primaryBtnClass}`}
                >
                  <Cast className="w-4 h-4" strokeWidth={2.2} />
                  <span>Поділитися своїм екраном</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="pt-4 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center space-x-2 flex-wrap gap-y-2">
            <button onClick={toggleMic} className={`press-btn group p-3 rounded-xl border ${isMicOn ? primaryBtnClass : idleBtnClass}`} title="Мікрофон">
              {isMicOn ? <Mic className="w-5 h-5" strokeWidth={2.2} /> : <MicOff className="w-5 h-5" strokeWidth={2.2} />}
            </button>

            <button onClick={() => toggleCamera()} className={`press-btn group p-3 rounded-xl border ${isCamOn ? primaryBtnClass : idleBtnClass}`} title="Камера">
              {isCamOn ? <Video className="w-5 h-5" strokeWidth={2.2} /> : <VideoOff className="w-5 h-5" strokeWidth={2.2} />}
            </button>

            {isCamOn && (
              <button onClick={switchPhoneCamera} className={`press-btn group p-3 rounded-xl border ${idleBtnClass}`} title="Перемкнути камеру">
                <SwitchCamera className="w-5 h-5" strokeWidth={2.2} />
              </button>
            )}

            {activeScreenStream && (
              <button type="button" onClick={toggleFullscreen} className={`press-btn group px-3.5 py-2.5 rounded-xl border text-xs font-medium inline-flex items-center space-x-2 ${idleBtnClass}`}>
                {isFullscreen ? <Minimize2 className="w-4 h-4" strokeWidth={2.2} /> : <Maximize2 className="w-4 h-4" strokeWidth={2.2} />}
                <span>{isFullscreen ? 'Згорнути' : 'На весь екран'}</span>
              </button>
            )}

            {setTheme && (
              <button type="button" onClick={toggleTheme} className={`press-btn group px-3.5 py-2.5 rounded-xl border text-xs font-medium inline-flex items-center space-x-2 ${idleBtnClass}`}>
                {isChristmas ? <Snowflake className="w-4 h-4" strokeWidth={2.2} /> : <MoonStar className="w-4 h-4" strokeWidth={2.2} />}
                <span>{isChristmas ? 'Новорічна' : 'Звичайна'}</span>
              </button>
            )}
          </div>

          <div className="flex items-center space-x-2">
            {canShareScreen && (
              <button onClick={toggleScreenShare} className={`press-btn group text-xs font-medium px-4 py-3 rounded-xl flex items-center space-x-2 border ${primaryBtnClass}`}>
                <Cast className="w-4 h-4" strokeWidth={2.2} />
                <span>{screenStream ? 'Зупинити показ' : 'Поділитися екраном'}</span>
              </button>
            )}

            <button onClick={onLeave} className="press-btn group p-3 bg-red-600/15 hover:bg-red-600 text-red-300 hover:text-white rounded-xl border border-red-400/25" title="Вийти в меню">
              <LogOut className="w-5 h-5" strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </div>

      {/* ПРАВА ЧАСТИНА */}
      <div className="w-full lg:w-80 flex flex-col gap-4 relative z-10">
        <div className={`border rounded-2xl p-4 space-y-3 ${panelClass}`}>
          <h4 className={`text-[11px] font-semibold uppercase tracking-wider ${isChristmas ? 'text-red-200/85' : 'text-slate-400'}`}>
            Камери учасників ({onlineUsers.length || 1})
          </h4>

          <div className={`relative border rounded-xl aspect-video overflow-hidden flex items-center justify-center ${innerSurfaceClass}`}>
            {isCamOn ? (
              <video
                ref={(el) => bindVideoEl(el, localStream, true)}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
              />
            ) : user.avatar ? (
              <img src={user.avatar} alt={user.name} style={{ width: 80, height: 80 }} className="rounded-full object-cover border-2 border-indigo-500/60" />
            ) : (
              <div style={{ width: 64, height: 64 }} className="rounded-full bg-indigo-600/20 flex items-center justify-center text-lg font-bold">
                {user.name?.[0]?.toUpperCase() || 'U'}
              </div>
            )}
            <div className="absolute bottom-2 left-2 bg-slate-950/85 px-2.5 py-1 rounded-lg border border-slate-800 flex items-center space-x-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="text-[11px] font-medium">{user.name} (Ти)</span>
            </div>
          </div>

          <div className={`relative border rounded-xl aspect-video overflow-hidden flex items-center justify-center ${innerSurfaceClass}`}>
            {remoteCamStream ? (
              <video
                ref={(el) => bindVideoEl(el, remoteCamStream, false)}
                autoPlay
                playsInline
                className="w-full h-full object-cover"
              />
            ) : otherParticipant?.avatar ? (
              <img src={otherParticipant.avatar} alt={otherParticipant.name} style={{ width: 80, height: 80 }} className="rounded-full object-cover border-2 border-emerald-400/70" />
            ) : (
              <div style={{ width: 64, height: 64 }} className="rounded-full bg-slate-800/80 flex items-center justify-center text-sm font-bold text-slate-400">
                {otherParticipant ? otherParticipant.name?.[0]?.toUpperCase() : 'Х'}
              </div>
            )}
            <div className="absolute bottom-2 left-2 bg-slate-950/85 px-2.5 py-1 rounded-lg border border-slate-800 flex items-center space-x-1.5">
              <span className={`w-2 h-2 rounded-full ${otherParticipant ? 'bg-emerald-500' : 'bg-slate-500'}`} />
              <span className="text-[11px] font-medium">
                {otherParticipant ? `${otherParticipant.name} (в мережі)` : 'Очікування учасника...'}
              </span>
            </div>
          </div>
        </div>

        <div className={`flex-1 border rounded-2xl p-4 flex flex-col justify-between min-h-[260px] ${panelClass}`}>
          <h4 className={`text-[11px] font-semibold uppercase tracking-wider mb-2 ${isChristmas ? 'text-red-200/85' : 'text-slate-400'}`}>
            Спільний чат кімнати
          </h4>

          <div className="flex-1 overflow-y-auto space-y-2 my-2 pr-1 max-h-60">
            {messages.length === 0 ? (
              <p className="text-xs italic text-center my-auto pt-12 text-slate-500">Тут будуть ваші повідомлення...</p>
            ) : (
              messages.map((msg) => {
                const isMine = msg.userId === user.id;
                return (
                  <div key={msg.id} className={`border rounded-xl p-2.5 text-xs ${isMine ? 'bg-indigo-600/20 border-indigo-500/30 ml-4' : 'bg-slate-950 border-slate-800/80 mr-4'}`}>
                    <span className="font-semibold block mb-0.5 text-indigo-400">{msg.sender}</span>
                    <span>{msg.text}</span>
                  </div>
                );
              })
            )}
            <div ref={chatEndRef} />
          </div>

          <form onSubmit={handleSendMessage} className="flex items-center space-x-2 pt-2">
            <input
              type="text"
              placeholder="Написати повідомлення..."
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              className="flex-1 border border-slate-800 bg-slate-950 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
            <button type="submit" className={`press-btn group p-2.5 rounded-xl ${primaryBtnClass}`} title="Надіслати">
              <SendHorizontal className="w-4 h-4" strokeWidth={2.2} />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}