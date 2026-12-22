import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';

import NotificationListener from '../../modules/notification-listener/src/NotificationListenerModule';
import { drainCaptures, isCapturing, readPending } from '@/db/bank-inbox';
import { db } from '@/db/client';
import { pendingCaptures, reviewableCaptures, untriedCaptures } from '@/db/repo/bank-captures';
import type { BankCapture } from '@/db/schema';
import { useAi } from '@/state/ai';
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
   * that is not happening. The row spins only for this id.
   */
  readingId: string | null;
  /**
   * Messages the running catch-up will still get to: an hourglass, not a retry.
   *
   * Empty whenever nothing is running, so an hourglass is always a promise that
   * something is coming. A pending message in neither place was tried and put
   * back (or has nothing to read it), and that is the one a tap can help.
   */
  queuedIds: string[];
  /** Read this one message now. Set by the catch-up hook, which holds the settings. */
  retry: (captureId: string) => void;
  reload: () => void;
};

export const useBankInbox = create<BankInboxStore>((set) => ({
  captures: [],
  waiting: 0,
  readingId: null,
  queuedIds: [],
  retry: () => {},
  reload: () =>
    set({
      captures: reviewableCaptures(db),
      // Capped read: this only ever feeds a count, and a backlog of thousands
      // would be a number nobody acts on differently from a backlog of fifty.
      waiting: pendingCaptures(db, 500).length,
    }),
}));

export type PendingState = 'reading' | 'queued' | 'stalled';

/** What is happening to a message, or null once it has been read or given up on. */
export function usePendingState(
  capture: Pick<BankCapture, 'id' | 'status'> | null
): PendingState | null {
  return useBankInbox((state) => pendingState(state, capture));
}

export function pendingState(
  { readingId, queuedIds }: Pick<BankInboxStore, 'readingId' | 'queuedIds'>,
  capture: Pick<BankCapture, 'id' | 'status'> | null
): PendingState | null {
  if (capture?.status !== 'pending') return null;
  if (capture.id === readingId) return 'reading';
  return queuedIds.includes(capture.id) ? 'queued' : 'stalled';
}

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
 * Nothing here is load-bearing. A message is read ONCE by itself; a failure leaves
 * it in the list to be read again when tapped, and the ledger untouched.
 */
export function BankCatchUp(): null {
  useBankCatchUp();
  return null;
}

/** Module-level so a foreground event during a read cannot start a second one. */
let running = false;

/** The run in progress and any that follow it, for a caller that must wait. */
let current: Promise<void> = Promise.resolve();

/**
 * A catch-up asked for WHILE one was running, kept rather than dropped.
 *
 * One more pass after the current one, with the newest settings, covers any
 * number of asks.
 */
let again: BankCatchUpInput | null = null;

/** Rows whose read button was tapped during a run, read once it is done. */
let retryIds: string[] = [];

/**
 * Give a message that arrived during a run its row, and its place in line, now.
 *
 * The run may have minutes left, and a notification with nothing to show for it
 * looks missed. Only messages nobody has tried join: one that already failed
 * waits for a tap, however many new ones arrive.
 */
function lineUpArrivals(input: BankCatchUpInput): void {
  try {
    if (!isCapturing()) return;
    if (drainCaptures(input.senders) > 0) useBankInbox.getState().reload();
    if (!input.aiEnabled) return;
    const untried = untriedCaptures(db).map((capture) => capture.id);
    useBankInbox.setState(({ queuedIds, readingId }) => ({
      queuedIds: [...new Set([...queuedIds, ...untried])].filter((id) => id !== readingId),
    }));
  } catch (error) {
    // The pass that follows drains again.
    console.warn('[bank] could not line up a new message', error);
  }
}

/**
 * Drain whatever was captured and read it.
 *
 * Exported because more than one thing legitimately wants to run it: the hook
 * below on launch, foreground and capture — and the Settings screen the moment
 * an API key is saved. Messages captured before there was a key sit `pending`
 * for want of one, and leaving them there until the next foreground is the same
 * "nothing appears to happen" the capture event exists to prevent.
 */
export type BankCatchUpInput = {
  senders: string[];
  homeCurrency: string;
  geminiModel: string;
  guidance?: string;
  /** Settings › Bank messages › Learn from past records. On when not said. */
  learnFromHistory?: boolean;
  /** Settings › Artificial intelligence › Use AI. Off: messages are still captured, and wait unread. */
  aiEnabled: boolean;
};

/**
 * Read ONE message again, because its read button was tapped.
 *
 * Only that one: the rest were put back for their own reasons, and each read is
 * a request on the user's key. During a run it joins the end of the line, and
 * its row says so at once — a tap that changed nothing on screen looks ignored.
 */
export async function retryBankMessage(input: BankCatchUpInput, captureId: string): Promise<void> {
  if (!running) return runBankCatchUp(input, [captureId]);
  if (!input.aiEnabled || retryIds.includes(captureId)) return;
  retryIds.push(captureId);
  useBankInbox.setState((state) => ({
    queuedIds: [...state.queuedIds.filter((id) => id !== captureId), captureId],
  }));
}

/** `only` limits the reading to those messages; without it, everything not tried yet. */
export function runBankCatchUp(input: BankCatchUpInput, only?: string[]): Promise<void> {
  if (running) {
    again = input;
    lineUpArrivals(input);
    // Settles once the pass just asked for is done too. Android may stop the
    // process the moment a background reading says it has finished.
    return current;
  }
  running = true;
  current = catchUp(input, only);
  return current;
}

async function catchUp(input: BankCatchUpInput, only?: string[]): Promise<void> {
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
          only,
          onQueue: (ids) =>
            useBankInbox.setState({ queuedIds: [...new Set([...ids, ...retryIds])] }),
          onReading: (readingId) => {
            useBankInbox.setState((state) => ({
              readingId,
              queuedIds: state.queuedIds.filter((id) => id !== readingId),
            }));
          },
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
    // A message not reached is still untried, and read next time. Nothing is lost and nothing
    // about the app should change because this failed.
    console.warn('[bank] catch-up failed', error);
  } finally {
    useBankInbox.setState({ readingId: null });
    if (again) {
      // The queue is left standing: the next pass announces its own, and clearing
      // it here would flash the read button between the two.
      const next = again;
      again = null;
      await catchUp(next);
    } else if (retryIds.length > 0) {
      const ids = retryIds;
      retryIds = [];
      await catchUp(input, ids);
    } else {
      running = false;
      useBankInbox.setState({ queuedIds: [] });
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
  const backgroundRead = useSetting('bankBackgroundRead');
  const { bank: reads, hasKey } = useAi();

  // The service reads this with no JavaScript running, so it needs its own copy.
  // Without a key or with AI off there is nothing to wake the phone for.
  useEffect(() => {
    if (hasKey === null) return;
    try {
      NotificationListener.setBackgroundRead(backgroundRead && reads);
    } catch (error) {
      console.warn('[bank] could not set background reading', error);
    }
  }, [backgroundRead, reads, hasKey]);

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
    useBankInbox.setState({ retry: (id) => void retryBankMessage(state.current, id) });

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
      capture = NotificationListener.addListener('onCapture', () => {
        // Behind another app this is background reading, which has its own
        // switch and its own job. Coming back to the app reads the rest.
        if (AppState.currentState === 'active') void attempt();
      });
    } catch (error) {
      console.warn('[bank] could not listen for captures', error);
    }

    return () => {
      foreground.remove();
      capture?.remove();
    };
  }, []);
}
