import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import {
  endTwinCall,
  selectCallActive,
  selectCallPeerId,
  selectCallPeerName,
} from '@store/slices/callSlice';
import { twinApi } from '@services/api';

type SdkInstance = {
  destroy: () => void;
  sendCommand: (command: unknown) => void;
};

// The SDK's round bubble renders at a fixed 250×360 (avatar + its own
// mic/speaker/hangup controls + disclaimer). We size our draggable shell to
// match it exactly.
const WIDGET_W = 250;
const WIDGET_H = 360;

/**
 * The twin call as JUST the SDK's round talking-avatar bubble — no wrapper
 * chrome — floating and DRAGGABLE, surviving page navigation (root-mounted).
 *
 * The SDK's root is `position: fixed` (it anchors itself to a viewport corner),
 * so a normal wrapper can't contain or move it. The trick: our shell carries a
 * CSS `transform`, which makes it the *containing block* for the SDK's fixed
 * root — the bubble then lives inside our shell and moves with it when we drag.
 * We must NOT pass a width/height `style` to the SDK (that stretches its fixed
 * root to the viewport, splitting the avatar to the top and controls to the
 * bottom — the bug this replaces).
 *
 * Our API mints the connection token server-side (the platform key never
 * reaches the browser).
 */
export const TwinCallOverlay: React.FC = () => {
  const dispatch = useAppDispatch();
  const active = useAppSelector(selectCallActive);
  const peerId = useAppSelector(selectCallPeerId);
  const peerName = useAppSelector(selectCallPeerName);
  const containerRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<SdkInstance | null>(null);
  const [phase, setPhase] = useState<'connecting' | 'live' | 'error'>('connecting');
  const [error, setError] = useState<string | null>(null);

  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const posRef = useRef(pos);
  posRef.current = pos;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setPhase('connecting');
    setError(null);
    setPos({
      x: Math.max(12, window.innerWidth - WIDGET_W - 24),
      y: Math.max(12, window.innerHeight - WIDGET_H - 24),
    });

    (async () => {
      try {
        const conn = (await (peerId
          ? twinApi.connectionTo(peerId)
          : twinApi.connection())) as { token?: string };
        if (cancelled) return;
        if (!conn?.token) throw new Error('The platform returned no call token');

        const [{ NapsterCompanionApiSdk, Position, DataChannelMessageType }] = await Promise.all([
          import('@touchcastllc/napster-companion-api'),
          import('@touchcastllc/napster-companion-api/styles'),
        ]);
        if (cancelled || !containerRef.current) return;

        // Greet the moment the avatar is live, so the twin opens the
        // conversation instead of waiting to be prompted.
        const greeting = peerName
          ? `You are ${peerName}'s digital twin. Warmly greet the person who just called and ask how you can help. Keep it to one short sentence.`
          : `Warmly greet the person who just called and ask what they'd like to work through today. Keep it to one short sentence.`;
        const sendGreeting = () => {
          try {
            instanceRef.current?.sendCommand({
              type: DataChannelMessageType.SEND_MESSAGE,
              data: { text: greeting, role: 'system', trigger_response: true },
            });
          } catch {
            /* data channel not ready — the twin will simply wait for the user */
          }
        };

        instanceRef.current = (await NapsterCompanionApiSdk.init(conn.token, {
          mountContainer: containerRef.current,
          position: Position.BOTTOM_RIGHT,
          avatarStyle: { view: 'round' },
          // The SDK's own hangup → clear our call state so the widget unmounts.
          onDestroy: () => dispatch(endTwinCall()),
          onAvatarReady: () => sendGreeting(),
        })) as unknown as SdkInstance;
        if (!cancelled) setPhase('live');
      } catch (err) {
        if (!cancelled) {
          setPhase('error');
          setError(err instanceof Error ? err.message : 'Could not start the call');
        }
      }
    })();

    return () => {
      cancelled = true;
      instanceRef.current?.destroy();
      instanceRef.current = null;
    };
  }, [active, peerId, peerName, dispatch]);

  // Drag: grab anywhere on the bubble. We only start moving after the pointer
  // travels a few px, so a plain tap still reaches the SDK's control buttons.
  const startDrag = (e: React.PointerEvent) => {
    const origin = posRef.current;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      dragging = true;
      const x = Math.min(
        Math.max(0, origin.x + (ev.clientX - startX)),
        window.innerWidth - WIDGET_W,
      );
      const y = Math.min(
        Math.max(0, origin.y + (ev.clientY - startY)),
        window.innerHeight - WIDGET_H,
      );
      setPos({ x, y });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  if (!active) return null;

  return (
    <div
      onPointerDown={startDrag}
      className="fixed left-0 top-0 z-[70] cursor-grab touch-none select-none active:cursor-grabbing"
      style={{
        width: WIDGET_W,
        height: WIDGET_H,
        // The transform both positions the shell AND makes it the containing
        // block for the SDK's `position: fixed` root — keeping it draggable.
        transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`,
      }}
    >
      {/* The SDK round bubble mounts here (avatar + its own controls). */}
      <div ref={containerRef} className="h-full w-full" />

      {phase === 'connecting' && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="flex flex-col items-center gap-2 text-text-secondary">
            <Loader2 size={24} className="animate-spin text-primary-light" />
            <p className="n-label-regular">Waking your twin…</p>
          </div>
        </div>
      )}
      {phase === 'error' && (
        <div className="glass-dropdown absolute inset-x-0 top-0 rounded-xl p-3 text-center">
          <p className="n-label-regular text-error">{error}</p>
          <button
            type="button"
            onClick={() => dispatch(endTwinCall())}
            className="mt-1.5 n-label-medium text-text-secondary hover:text-text-primary"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
};
