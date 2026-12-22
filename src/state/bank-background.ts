import { AppRegistry } from 'react-native';

import { sqliteDb } from '@/db/client';
import { schemaIsCurrent } from '@/db/migrated';
import { getSetting } from '@/db/settings';
import { runBankCatchUp } from '@/state/bank';

/**
 * Reading bank messages while the app is closed.
 *
 * Started by `BankReadWorker.kt` when a message is captured, and only while
 * Settings › Artificial intelligence › Bank messages › *Read in the background* is on. It is the
 * ordinary catch-up: same queue, same one try per message.
 *
 * Settings come from SQLITE, not the store: with no screen the store was never
 * loaded and would answer with its defaults.
 */
export async function readInBackground(): Promise<void> {
  try {
    // Just updated and not opened since: the tables may not have the columns
    // this code writes. Migrations run when the app opens, and so can this.
    if (!schemaIsCurrent(sqliteDb)) return;
    if (!getSetting('bankBackgroundRead') || !getSetting('aiEnabled')) return;

    await runBankCatchUp({
      senders: getSetting('bankSenders'),
      homeCurrency: getSetting('homeCurrency'),
      geminiModel: getSetting('geminiModel'),
      guidance: getSetting('bankGuidance'),
      learnFromHistory: getSetting('bankLearnFromHistory'),
      aiEnabled: true,
    });
  } catch (error) {
    // Nothing is lost: what was not read is read when the app opens.
    console.warn('[bank] background reading failed', error);
  }
}

/** The name `BankReadWorker.kt` asks for. */
AppRegistry.registerHeadlessTask('PeaceBankRead', () => readInBackground);
