import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';

import NotificationListener from '../../modules/notification-listener/src/NotificationListenerModule';
import { drainCaptures, isCapturing, readPending } from '@/db/bank-inbox';
import { db } from '@/db/client';
import { pendingCaptures, reviewableCaptures } from '@/db/repo/bank-captures';
import type { BankCapture } from '@/db/schema';
import { useSetting } from '@/state/settings';
import { track } from '@/state/stalls';

/**
 * The inbox, held where every screen can see it change.
 *
 * NOT queried per screen, and that is the whole point. Reading a message takes a
 * network round trip, so the catch-up finishes SECONDS after the records list
 * has already loaded and found nothing — and the row then stayed invisible
 * until something else happened to re-render, which on a device meant changing
 * month or reopening the app. A screen that asks once cannot learn about an
 * answer that arrives later.
 *
 * Same shape as the settings store: SQLite stays the source of truth and this
 * is the in-memory copy that makes a change repaint every screen rather than
 * only the one that caused it.
 */
type BankInboxStore = {
  /** Read and awaiting a decision — what the records list shows. */
  captures: BankCapture[];
  /** Captured but not yet read, for the Settings card to report. */
  waiting: number;
  /**
   * The message being read at this moment, or null.
   *
   * `pending` alone cannot say this: a message whose read timed out or met a
   * busy model is put back as `pending` too, and a spinner on it claims work
   * that is not happening. The row spins only for this id and offers a retry
   * for every other pending one.
   */
  readingId: string | null;
  /** Read what is waiting now. Set by the catch-up hook, which holds the settings. */
  retry: () => void;
  reload: () => void;
};

export const useBankInbox = create<BankInboxStore>((set) => ({
  captures: [],
  waiting: 0,
  readingId: null,
  retry: () => {},
  reload: () =>
    set({
      captures: reviewableCaptures(db),
      // Capped read: this only ever feeds a count, and a backlog of thousands
      // would be a number nobody acts on differently from a backlog of fifty.
      waiting: pendingCaptures(db, 500).length,
    }),
}));

/**
 * Collecting bank messages, such as Android permits.
 *
 * THE MECHANISM IS THE APP BEING OPENED, exactly as it is for the Drive backup.
 * The listener service writes captures to a small native store whenever they
 * arrive — including while the app is closed, which is most of the time — and
 * this drains that store on launch and on every return to the foreground.
 *
 * Reading them costs a network request each, so it happens here rather than in
 * the service: a bank alert at 2am must not wake the phone to talk to Google,
 * and there is nothing waiting on the answer until somebody opens the app.
 *
 * Nothing here is load-bearing. Every failure leaves the messages in the queue
 * to be read next time, and the ledger untouched.
 */
export function BankCatchUp(): null {
  useBankCatchUp();
  return null;
}

/** Module-level so a foreground event during a read cannot start a second one. */
let running = false;

/**
 * A catch-up asked for WHILE one was running, kept rather than dropped.
 *
 * Dropping it meant a message arriving during a read was not even drained — no
 * row at all — until the next launch, foreground or message. One more pass
 * after the current one, with the newest settings, covers any number of asks.
 */
let again: Parameters<typeof runBankCatchUp>[0] | null = null;

/**
 * Drain whatever was captured and read it.
 *
 * Exported because more than one thing legitimately wants to run it: the hook
 * below on launch, foreground and capture — and the Settings screen the moment
 * an API key is saved. Messages captured before there was a key sit `pending`
 * for want of one, and leaving them there until the next foreground is the same
 * "nothing appears to happen" the capture event exists to prevent.
 */
export async function runBankCatchUp(input: {
  senders: string[];
  homeCurrency: string;
  geminiModel: string;
  guidance?: string;
  /** Settings › Bank messages › Learn from past records. On when not said. */
  learnFromHistory?: boolean;
  /** Settings › AI › Use AI. Off: messages are still captured, and wait unread. */
  aiEnabled: boolean;
}): Promise<void> {
  if (running) {
    again = input;
    return;
  }
  running = true;
  try {
    // Asked every time rather than cached: the user can switch capture off in
    // Settings between one call and the next.
    if (!isCapturing()) return;

    // THE DRAIN HAPPENS EVEN WITH NO SENDERS CONFIGURED. The native store is
    // bounded, so leaving unwanted messages in it would let a chatty group chat
    // push a bank's own message out before it was ever read.
    const drained = await track('bank:drain', async () => drainCaptures(input.senders));
    // Straight away, so a captured message shows as waiting even while the
    // reading of it is still in flight.
    if (drained > 0) useBankInbox.getState().reload();

    // AI switched off: captured and counted as waiting, but nothing is sent.
    // Turning it back on reads them (the Settings switch kicks a catch-up).
    if (!input.aiEnabled) return;

    /**
     * Repainted after EACH message, not once at the end.
     *
     * A queue of five is five network round trips, and reloading only after the
     * last one meant the first four sat finished and invisible for as long as
     * the slowest took — the app holding answers it already had. The store is
     * cheap to reload and the screens are already subscribed.
     */
    const outcome = await track('bank:read', () =>
      readPending(
        input.homeCurrency,
        input.geminiModel,
        input.guidance ?? '',
        () => useBankInbox.getState().reload(),
        {
          learnFromHistory: input.learnFromHistory ?? true,
          onReading: (readingId) => useBankInbox.setState({ readingId }),
        }
      )
    );

    /**
     * THE REASON THE STORE EXISTS.
     *
     * Reading is a network round trip, so it lands well after every screen has
     * drawn. Without this the row appeared only when something else happened to
     * re-render — which on a device meant switching month or reopening the app,
     * and looked exactly like the feature not working.
     */
    if (outcome.read > 0 || outcome.failed > 0 || outcome.deferred > 0) {
      useBankInbox.getState().reload();
    }
  } catch (error) {
    // A message left pending is read next time. Nothing is lost and nothing
    // about the app should change because this failed.
    console.warn('[bank] catch-up failed', error);
  } finally {
    running = false;
    useBankInbox.setState({ readingId: null });
    if (again) {
      const next = again;
      again = null;
      void runBankCatchUp(next);
    }
  }
}

export function useBankCatchUp(): void {
  const senders = useSetting('bankSenders');
  const homeCurrency = useSetting('homeCurrency');
  const geminiModel = useSetting('geminiModel');
  const guidance = useSetting('bankGuidance');
  const learnFromHistory = useSetting('bankLearnFromHistory');
  const aiEnabled = useSetting('aiEnabled');

  // Read through a ref inside the listener so the subscription is created once
  // rather than rebuilt whenever a setting changes. Written in an effect, never
  // during render — a ref mutated mid-render is invisible to React.
  const state = useRef({
    senders,
    homeCurrency,
    geminiModel,
    guidance,
    learnFromHistory,
    aiEnabled,
  });
  useEffect(() => {
    state.current = { senders, homeCurrency, geminiModel, guidance, learnFromHistory, aiEnabled };
  });

  useEffect(() => {
    const attempt = () => runBankCatchUp(state.current);
    useBankInbox.setState({ retry: () => void attempt() });

    void attempt();

    const foreground = AppState.addEventListener('change', (next) => {
      if (next === 'active') void attempt();
    });

    /**
     * A message arriving WHILE THE APP IS OPEN.
     *
     * The two triggers above only fire on launch and on returning to the
     * foreground, so a notification landing while someone is looking at the
     * records list produced nothing at all until they navigated — which reads
     * exactly like the feature being broken. The native side signals the moment
     * it captures something.
     *
     * Wrapped, because a build whose native module predates this event has no
     * `addListener` for it and must not take the app down over a nicety.
     */
    let capture: { remove: () => void } | null = null;
    try {
      capture = NotificationListener.addListener('onCapture', () => void attempt());
    } catch (error) {
      console.warn('[bank] could not listen for captures', error);
    }

    return () => {
      foreground.remove();
      capture?.remove();
    };
  }, []);
}
