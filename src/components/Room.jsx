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
} from 'lucide-react';
import Snowfall from './Snowfall';

const ROOM_ID = 'main-room';
const TWENTY_MINUTES_SECONDS = 20 * 60;
const COOKIES_PER_SESSION = 5;

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    // За потреби додай свій TURN-сервер для мобільних мереж:
    // { urls: 'turn:YOUR_TURN_HOST:3478', username: '...', credential: '...' },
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
  const [remoteAudioStream, setRemoteAudioStream] = useState(null);
  const [needsAudioUnlock, setNeedsAudioUnlock] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showPiPCamera, setShowPiPCamera] = useState(true);
  const [secondsWatched, setSecondsWatched] = useState(0);
  const [messages, setMessages] = useState([]);
  const [newMessage, setNewMessage] = useState('');
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [isChannelReady, setIsChannelReady] = useState(false);

  const localVideoRef = useRef(null);
  const pipVideoRef = useRef(null);
  const remoteCamVideoRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const screenVideoRef = useRef(null);
  const screenStageRef = useRef(null);
  const chatEndRef = useRef(null);

  const channelRef = useRef(null);
  // peersRef[kind][peerId] = RTCPeerConnection, де kind: 'cam' | 'screen'
  const peersRef = useRef({ cam: {}, screen: {} });
  const pendingIceRef = useRef({ cam: {}, screen: {} });
  const localStreamRef = useRef(null);
  const screenStreamRef = useRef(null);

  const isChristmas = theme === 'christmas';

  useEffect(() => {
    localStreamRef.current = localStream;
  }, [localStream]);

  useEffect(() => {
    screenStreamRef.current = screenStream;
  }, [screenStream]);

  // Таймер печеньок: +5 за кожні 20 хвилин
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
    if (localVideoRef.current) localVideoRef.current.srcObject = localStream;
    if (pipVideoRef.current) pipVideoRef.current.srcObject = localStream;
  }, [localStream, isCamOn, screenStream, remoteScreenStream, showPiPCamera]);

  useEffect(() => {
    if (remoteCamVideoRef.current) {
      remoteCamVideoRef.current.srcObject = remoteCamStream;
    }
  }, [remoteCamStream]);

  useEffect(() => {
    const audioEl = remoteAudioRef.current;
    if (!audioEl || !remoteAudioStream) return;
    audioEl.srcObject = remoteAudioStream;
    audioEl
      .play()
      .then(() => setNeedsAudioUnlock(false))
      .catch(() => setNeedsAudioUnlock(true));
  }, [remoteAudioStream]);

  useEffect(() => {
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = screenStream || remoteScreenStream || null;
    }
  }, [screenStream, remoteScreenStream]);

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

  const flushIceQueue = useCallback(async (kind, peerId, pc) => {
    const queue = pendingIceRef.current[kind]?.[peerId] || [];
    pendingIceRef.current[kind][peerId] = [];
    for (const candidate of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.error(`ICE error (${kind}):`, err);
      }
    }
  }, []);

  const closePeer = useCallback((kind, peerId) => {
    const pc = peersRef.current[kind]?.[peerId];
    if (pc) {
      pc.close();
      delete peersRef.current[kind][peerId];
    }
    if (pendingIceRef.current[kind]) {
      delete pendingIceRef.current[kind][peerId];
    }
  }, []);

  const createPeerConnection = useCallback(
    (kind, peerId) => {
      closePeer(kind, peerId);
      const pc = new RTCPeerConnection(ICE_SERVERS);
      peersRef.current[kind][peerId] = pc;

      const sourceStream = kind === 'cam' ? localStreamRef.current : screenStreamRef.current;
      if (sourceStream) {
        sourceStream.getTracks().forEach((track) => {
          pc.addTrack(track, sourceStream);
        });
      }

      pc.ontrack = (event) => {
        const track = event.track;
        const stream = event.streams?.[0] || new MediaStream([track]);

        if (kind === 'cam') {
          if (track.kind === 'audio') {
            setRemoteAudioStream((prev) => {
              const next = prev || new MediaStream();
              next.getAudioTracks().forEach((t) => next.removeTrack(t));
              next.addTrack(track);
              return next;
            });
          }
          if (track.kind === 'video') {
            setRemoteCamStream(stream);
          }
        } else if (kind === 'screen') {
          if (track.kind === 'video') {
            setRemoteScreenStream(stream);
          }
          if (track.kind === 'audio') {
            setRemoteAudioStream((prev) => {
              const next = prev || new MediaStream();
              next.addTrack(track);
              return next;
            });
          }
        }
      };

      pc.onicecandidate = (event) => {
        if (event.candidate && channelRef.current) {
          channelRef.current.send({
            type: 'broadcast',
            event: 'webrtc-ice',
            payload: {
              kind,
              from: user.id,
              to: peerId,
              candidate: event.candidate,
            },
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (
          pc.connectionState === 'failed' ||
          pc.connectionState === 'closed' ||
          pc.connectionState === 'disconnected'
        ) {
          if (kind === 'cam') setRemoteCamStream(null);
          if (kind === 'screen') setRemoteScreenStream(null);
        }
      };

      return pc;
    },
    [closePeer, user.id]
  );

  const sendOfferToPeer = useCallback(
    async (kind, peerId, stream) => {
      if (!channelRef.current || !peerId || peerId === user.id) return;
      const pc = createPeerConnection(kind, peerId);
      if (stream) {
        stream.getTracks().forEach((track) => {
          pc.addTrack(track, stream);
        });
      }
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        channelRef.current.send({
          type: 'broadcast',
          event: 'webrtc-offer',
          payload: { kind, from: user.id, to: peerId, offer },
        });
      } catch (err) {
        console.error(`Offer error (${kind}):`, err);
      }
    },
    [createPeerConnection, user.id]
  );

  // Realtime: Presence + Чат + WebRTC Signaling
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
      .on('presence', { event: 'join' }, ({ key }) => {
        syncPresence();
        if (key === user.id) return;
        if (localStreamRef.current) {
          sendOfferToPeer('cam', key, localStreamRef.current);
        }
        if (screenStreamRef.current) {
          sendOfferToPeer('screen', key, screenStreamRef.current);
        }
      })
      .on('presence', { event: 'leave' }, ({ key }) => {
        syncPresence();
        closePeer('cam', key);
        closePeer('screen', key);
        if (key !== user.id) {
          setRemoteCamStream(null);
          setRemoteScreenStream(null);
          setRemoteAudioStream(null);
        }
      })
      .on('broadcast', { event: 'webrtc-offer' }, async ({ payload }) => {
        const { kind = 'cam', from, to, offer } = payload || {};
        if (to !== user.id) return;
        const pc = createPeerConnection(kind, from);
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(offer));
          await flushIceQueue(kind, from, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          channel.send({
            type: 'broadcast',
            event: 'webrtc-answer',
            payload: { kind, from: user.id, to: from, answer },
          });
        } catch (err) {
          console.error(`Answer error (${kind}):`, err);
        }
      })
      .on('broadcast', { event: 'webrtc-answer' }, async ({ payload }) => {
        const { kind = 'cam', from, to, answer } = payload || {};
        if (to !== user.id) return;
        const pc = peersRef.current[kind]?.[from];
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(answer));
          await flushIceQueue(kind, from, pc);
        } catch (err) {
          console.error(`Set remote answer error (${kind}):`, err);
        }
      })
      .on('broadcast', { event: 'webrtc-ice' }, async ({ payload }) => {
        const { kind = 'cam', from, to, candidate } = payload || {};
        if (to !== user.id || !candidate) return;
        const pc = peersRef.current[kind]?.[from];
        if (!pc || !pc.remoteDescription) {
          if (!pendingIceRef.current[kind][from]) pendingIceRef.current[kind][from] = [];
          pendingIceRef.current[kind][from].push(candidate);
          return;
        }
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.error(`Add ICE error (${kind}):`, err);
        }
      })
      .on('broadcast', { event: 'chat-message' }, ({ payload }) => {
        setMessages((prev) => {
          if (prev.some((m) => m.id === payload.id)) return prev;
          return [...prev, payload];
        });
      })
      .on('broadcast', { event: 'screen-stopped' }, ({ payload }) => {
        closePeer('screen', payload?.from);
        setRemoteScreenStream(null);
      })
      .on('broadcast', { event: 'cam-stopped' }, ({ payload }) => {
        closePeer('cam', payload?.from);
        setRemoteCamStream(null);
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
      Object.keys(peersRef.current.cam).forEach((id) => closePeer('cam', id));
      Object.keys(peersRef.current.screen).forEach((id) => closePeer('screen', id));
      supabase.removeChannel(channel);
      channelRef.current = null;
      setIsChannelReady(false);
    };
  }, [user.id, user.name, user.avatar, closePeer, createPeerConnection, flushIceQueue, sendOfferToPeer]);

  useEffect(() => {
    return () => {
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const otherParticipant = onlineUsers.find((u) => u.id !== user.id) || null;
  const activeScreenStream = screenStream || remoteScreenStream;

  const unlockAudio = () => {
    if (!remoteAudioRef.current) return;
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
        else if (screenVideoRef.current?.webkitEnterFullscreen) {
          screenVideoRef.current.webkitEnterFullscreen();
        } else setIsFullscreen(true);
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

  const syncCamToOthers = useCallback(
    async (stream) => {
      const peerIds = onlineUsers.map((u) => u.id).filter((id) => id !== user.id);
      for (const peerId of peerIds) {
        await sendOfferToPeer('cam', peerId, stream);
      }
    },
    [onlineUsers, sendOfferToPeer, user.id]
  );

  const toggleCamera = async (customFacingMode = facingMode) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      alert('Камера доступна лише по HTTPS.');
      return;
    }

    if (isCamOn && customFacingMode === facingMode) {
      localStream?.getTracks().forEach((t) => t.stop());
      setLocalStream(null);
      setIsCamOn(false);
      Object.keys(peersRef.current.cam).forEach((id) => closePeer('cam', id));
      channelRef.current?.send({
        type: 'broadcast',
        event: 'cam-stopped',
        payload: { from: user.id },
      });
      return;
    }

    try {
      localStream?.getTracks().forEach((t) => t.stop());
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: customFacingMode },
        audio: isMicOn,
      });
      localStreamRef.current = stream;
      setLocalStream(stream);
      setFacingMode(customFacingMode);
      setIsCamOn(true);
      await syncCamToOthers(stream);
    } catch (err) {
      console.error('Camera error:', err);
      alert('Не вдалося отримати доступ до камери.');
    }
  };

  const switchPhoneCamera = () => {
    const nextMode = facingMode === 'user' ? 'environment' : 'user';
    toggleCamera(nextMode);
  };

  const toggleMic = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      alert('Мікрофон доступний лише по HTTPS.');
      return;
    }

    if (isMicOn) {
      localStream?.getAudioTracks().forEach((t) => t.stop());
      setIsMicOn(false);
      if (localStream && localStream.getVideoTracks().length === 0) {
        setLocalStream(null);
        localStreamRef.current = null;
      }
      return;
    }

    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      let combined = localStreamRef.current;
      if (combined) {
        combined.getAudioTracks().forEach((t) => combined.removeTrack(t));
        audioStream.getAudioTracks().forEach((t) => combined.addTrack(t));
      } else {
        combined = audioStream;
      }
      localStreamRef.current = combined;
      setLocalStream(combined);
      setIsMicOn(true);
      await syncCamToOthers(combined);
    } catch (err) {
      alert('Не вдалося увімкнути мікрофон: ' + err.message);
    }
  };

  const stopScreenShare = useCallback(() => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      setScreenStream(null);
      setIsFullscreen(false);
      Object.keys(peersRef.current.screen).forEach((id) => closePeer('screen', id));
      channelRef.current?.send({
        type: 'broadcast',
        event: 'screen-stopped',
        payload: { from: user.id },
      });
    }
  }, [closePeer, user.id]);

  const toggleScreenShare = async () => {
    if (screenStream) {
      stopScreenShare();
      return;
    }
    if (!canShareScreen) return;

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      stream.getVideoTracks()[0].onended = () => stopScreenShare();
      screenStreamRef.current = stream;
      setScreenStream(stream);
      setShowPiPCamera(true);

      const peerIds = onlineUsers.map((u) => u.id).filter((id) => id !== user.id);
      for (const peerId of peerIds) {
        await sendOfferToPeer('screen', peerId, stream);
      }
    } catch (err) {
      console.error('Screen share cancelled:', err);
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

            {needsAudioUnlock && (
              <button
                type="button"
                onClick={unlockAudio}
                className="press-btn inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-bold text-[11px]"
              >
                <Volume2 className="w-3.5 h-3.5" strokeWidth={2.4} />
                <span>Увімкнути звук співрозмовника</span>
              </button>
            )}
          </div>

          <div className="text-[11px] opacity-80">
            +5 печеньок через: <strong>{minsLeft}:{String(secsLeft).padStart(2, '0')}</strong>
          </div>
        </div>

        <div
          ref={screenStageRef}
          className={`flex-1 border rounded-xl flex items-center justify-center relative overflow-hidden min-h-[360px] ${innerSurfaceClass} ${
            isFullscreen ? 'fixed inset-0 z-50 rounded-none min-h-screen border-0 bg-black' : ''
          }`}
        >
          {activeScreenStream ? (
            <>
              <video
                ref={screenVideoRef}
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
                  {isFullscreen ? (
                    <Minimize2 className="w-4 h-4" strokeWidth={2.2} />
                  ) : (
                    <Maximize2 className="w-4 h-4" strokeWidth={2.2} />
                  )}
                </button>
              </div>

              {showPiPCamera && (
                <div
                  style={{ width: 168, height: 104 }}
                  className={`absolute bottom-3 right-3 z-20 rounded-xl overflow-hidden border shadow-2xl flex items-center justify-center backdrop-blur-md ${
                    isChristmas
                      ? 'bg-red-950/90 border-red-200/40'
                      : 'bg-slate-900/95 border-indigo-400/35'
                  }`}
                >
                  {isCamOn ? (
                    <video
                      ref={pipVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className={`w-full h-full object-cover ${
                        facingMode === 'user' ? 'scale-x-[-1]' : ''
                      }`}
                    />
                  ) : user.avatar ? (
                    <img
                      src={user.avatar}
                      alt={user.name}
                      style={{ width: 52, height: 52 }}
                      className="rounded-full object-cover border-2 border-white/40"
                    />
                  ) : (
                    <div
                      style={{ width: 44, height: 44 }}
                      className="rounded-full bg-indigo-600/30 flex items-center justify-center text-sm font-bold text-white"
                    >
                      {user.name?.[0]?.toUpperCase() || 'U'}
                    </div>
                  )}

                  <div className="absolute bottom-1.5 left-1.5 bg-black/75 px-2 py-0.5 rounded-md flex items-center space-x-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    <span className="text-[10px] font-medium text-white truncate max-w-[115px]">
                      {user.name}
                    </span>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="text-center p-6 max-w-md space-y-3">
              <div
                className={`w-16 h-16 rounded-2xl mx-auto flex items-center justify-center border ${
                  isChristmas
                    ? 'bg-red-900/45 border-red-300/25 text-red-200'
                    : 'bg-slate-900 border-slate-800 text-indigo-400/80'
                }`}
              >
                <Film className="w-8 h-8" strokeWidth={2} />
              </div>
              <h3 className="text-lg font-bold text-white">Ніхто зараз не транслює екран</h3>
              {canShareScreen ? (
                <>
                  <p className={`text-xs ${isChristmas ? 'text-red-200/80' : 'text-slate-400'}`}>
                    Ти чи Христя можете у будь-який момент запустити фільм чи відео з ютубу.
                  </p>
                  <button
                    onClick={toggleScreenShare}
                    className={`press-btn group mt-2 text-xs font-medium px-4 py-2.5 rounded-xl inline-flex items-center space-x-2 border ${primaryBtnClass}`}
                  >
                    <Cast className="w-4 h-4" strokeWidth={2.2} />
                    <span>Поділитися своїм екраном</span>
                  </button>
                </>
              ) : (
                <p className={`text-xs ${isChristmas ? 'text-red-200/80' : 'text-slate-400'}`}>
                  Трансляцію екрана можна запустити з ноутбука або ПК. З телефона зручно дивитися стрім і вмикати камеру.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="pt-4 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center space-x-2 flex-wrap gap-y-2">
            <button
              onClick={toggleMic}
              className={`press-btn group p-3 rounded-xl border ${isMicOn ? primaryBtnClass : idleBtnClass}`}
              title={isMicOn ? 'Вимкнути мікрофон' : 'Увімкнути мікрофон'}
            >
              {isMicOn ? <Mic className="w-5 h-5" strokeWidth={2.2} /> : <MicOff className="w-5 h-5" strokeWidth={2.2} />}
            </button>

            <button
              onClick={() => toggleCamera()}
              className={`press-btn group p-3 rounded-xl border ${isCamOn ? primaryBtnClass : idleBtnClass}`}
              title={isCamOn ? 'Вимкнути камеру' : 'Увімкнути камеру'}
            >
              {isCamOn ? <Video className="w-5 h-5" strokeWidth={2.2} /> : <VideoOff className="w-5 h-5" strokeWidth={2.2} />}
            </button>

            {isCamOn && (
              <button
                onClick={switchPhoneCamera}
                className={`press-btn group p-3 rounded-xl border ${idleBtnClass}`}
                title="Перемкнути камеру"
              >
                <SwitchCamera className="w-5 h-5" strokeWidth={2.2} />
              </button>
            )}

            {activeScreenStream && (
              <button
                type="button"
                onClick={toggleFullscreen}
                className={`press-btn group px-3.5 py-2.5 rounded-xl border text-xs font-medium inline-flex items-center space-x-2 ${idleBtnClass}`}
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="w-4 h-4" strokeWidth={2.2} />
                    <span>Згорнути</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-4 h-4" strokeWidth={2.2} />
                    <span>На весь екран</span>
                  </>
                )}
              </button>
            )}

            {setTheme && (
              <button
                type="button"
                onClick={toggleTheme}
                className={`press-btn group px-3.5 py-2.5 rounded-xl border text-xs font-medium inline-flex items-center space-x-2 ${idleBtnClass}`}
              >
                {isChristmas ? (
                  <>
                    <Snowflake className="w-4 h-4" strokeWidth={2.2} />
                    <span>Новорічна</span>
                  </>
                ) : (
                  <>
                    <MoonStar className="w-4 h-4" strokeWidth={2.2} />
                    <span>Звичайна</span>
                  </>
                )}
              </button>
            )}
          </div>

          <div className="flex items-center space-x-2">
            {canShareScreen && (
              <button
                onClick={toggleScreenShare}
                className={`press-btn group text-xs font-medium px-4 py-3 rounded-xl flex items-center space-x-2 border ${primaryBtnClass}`}
              >
                <Cast className="w-4 h-4" strokeWidth={2.2} />
                <span>{screenStream ? 'Зупинити показ' : 'Поділитися екраном'}</span>
              </button>
            )}

            <button
              onClick={onLeave}
              className="press-btn group p-3 bg-red-600/15 hover:bg-red-600 text-red-300 hover:text-white rounded-xl border border-red-400/25"
              title="Вийти в меню"
            >
              <LogOut className="w-5 h-5" strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </div>

      {/* ПРАВА ЧАСТИНА */}
      <div className="w-full lg:w-80 flex flex-col gap-4 relative z-10">
        <div className={`border rounded-2xl p-4 space-y-3 ${panelClass}`}>
          <h4
            className={`text-[11px] font-semibold uppercase tracking-wider ${
              isChristmas ? 'text-red-200/85' : 'text-slate-400'
            }`}
          >
            Камери учасників ({onlineUsers.length || 1})
          </h4>

          <div className={`relative border rounded-xl aspect-video overflow-hidden flex items-center justify-center ${innerSurfaceClass}`}>
            {isCamOn ? (
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
              />
            ) : user.avatar ? (
              <img
                src={user.avatar}
                alt={user.name}
                style={{ width: 80, height: 80 }}
                className={`rounded-full object-cover border-2 shadow-lg ${
                  isChristmas ? 'border-red-200/80' : 'border-indigo-500/60'
                }`}
              />
            ) : (
              <div
                style={{ width: 64, height: 64 }}
                className={`rounded-full border flex items-center justify-center text-lg font-bold ${
                  isChristmas
                    ? 'bg-red-800/40 border-red-300/30 text-red-100'
                    : 'bg-indigo-600/20 border-indigo-500/30 text-indigo-400'
                }`}
              >
                {user.name?.[0]?.toUpperCase() || 'U'}
              </div>
            )}

            <div
              className={`absolute bottom-2 left-2 backdrop-blur-sm px-2.5 py-1 rounded-lg border flex items-center space-x-1.5 ${
                isChristmas ? 'bg-red-950/90 border-red-300/25' : 'bg-slate-950/85 border-slate-800'
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="text-[11px] font-medium text-white">{user.name} (Ти)</span>
            </div>
          </div>

          <div className={`relative border rounded-xl aspect-video overflow-hidden flex items-center justify-center ${innerSurfaceClass}`}>
            {remoteCamStream ? (
              <video
                ref={remoteCamVideoRef}
                autoPlay
                playsInline
                className="w-full h-full object-cover"
              />
            ) : otherParticipant?.avatar ? (
              <img
                src={otherParticipant.avatar}
                alt={otherParticipant.name}
                style={{ width: 80, height: 80 }}
                className="rounded-full object-cover border-2 border-emerald-400/70 shadow-lg"
              />
            ) : (
              <div
                style={{ width: 64, height: 64 }}
                className={`rounded-full flex items-center justify-center text-sm font-bold ${
                  isChristmas ? 'bg-red-900/60 text-red-200' : 'bg-slate-800/80 text-slate-400'
                }`}
              >
                {otherParticipant ? otherParticipant.name?.[0]?.toUpperCase() : 'Х'}
              </div>
            )}

            <div
              className={`absolute bottom-2 left-2 backdrop-blur-sm px-2.5 py-1 rounded-lg border flex items-center space-x-1.5 ${
                isChristmas ? 'bg-red-950/90 border-red-300/25' : 'bg-slate-950/85 border-slate-800'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${otherParticipant ? 'bg-emerald-500' : 'bg-slate-500'}`} />
              <span className={`text-[11px] font-medium ${isChristmas ? 'text-red-100' : 'text-slate-300'}`}>
                {otherParticipant ? `${otherParticipant.name} (в мережі)` : 'Очікування учасника...'}
              </span>
            </div>
          </div>
        </div>

        <div className={`flex-1 border rounded-2xl p-4 flex flex-col justify-between min-h-[260px] ${panelClass}`}>
          <h4
            className={`text-[11px] font-semibold uppercase tracking-wider mb-2 ${
              isChristmas ? 'text-red-200/85' : 'text-slate-400'
            }`}
          >
            Спільний чат кімнати
          </h4>

          <div className="flex-1 overflow-y-auto space-y-2 my-2 pr-1 max-h-60">
            {messages.length === 0 ? (
              <p className={`text-xs italic text-center my-auto pt-12 ${isChristmas ? 'text-red-200/60' : 'text-slate-500'}`}>
                Тут будуть ваші повідомлення...
              </p>
            ) : (
              messages.map((msg) => {
                const isMine = msg.userId === user.id;
                return (
                  <div
                    key={msg.id}
                    className={`border rounded-xl p-2.5 text-xs ${
                      isMine
                        ? isChristmas
                          ? 'bg-red-800/50 border-red-300/30 ml-4'
                          : 'bg-indigo-600/20 border-indigo-500/30 ml-4'
                        : isChristmas
                        ? 'bg-red-950/85 border-red-300/20 mr-4'
                        : 'bg-slate-950 border-slate-800/80 mr-4'
                    }`}
                  >
                    <span className={`font-semibold block mb-0.5 ${isChristmas ? 'text-red-200' : 'text-indigo-400'}`}>
                      {msg.sender}
                    </span>
                    <span className={isChristmas ? 'text-red-50' : 'text-slate-200'}>{msg.text}</span>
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
              className={`flex-1 border rounded-xl px-3 py-2 text-xs text-white focus:outline-none ${
                isChristmas
                  ? 'bg-red-950/85 border-red-300/25 focus:border-red-200'
                  : 'bg-slate-950 border-slate-800 focus:border-indigo-500'
              }`}
            />
            <button
              type="submit"
              className={`press-btn group p-2.5 rounded-xl ${primaryBtnClass}`}
              title="Надіслати повідомлення"
            >
              <SendHorizontal className="w-4 h-4" strokeWidth={2.2} />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}