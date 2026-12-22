import { BankMessagesCard } from '@/components/bank-card';
import { AiNotice, SettingsPage } from '@/components/settings-ui';
import { SECTIONS } from '@/constants/sections';

/** Settings › Artificial intelligence › Bank messages. "Allow…" leads to setup's disclosure, never past it. */
export default function BankSettings() {
  return (
    <SettingsPage
      title="Bank messages"
      {...SECTIONS.bank}
      testID="settings-bank">
      <AiNotice
        message={{
          'no-key':
            'Works without AI: messages wait in Records for you to fill in. Add a Gemini key to have them read for you.',
          'ai-off':
            'Works without AI: messages wait in Records for you to fill in. Turn on Use AI to have them read for you.',
        }}
      />
      <BankMessagesCard />
    </SettingsPage>
  );
}
