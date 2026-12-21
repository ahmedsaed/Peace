/** @jest-environment node */
import { createFileDb } from '../test/db';
import { schemaIsCurrent } from './migrated';

const open = (upTo?: number) => {
  const { sqlite } = createFileDb('peace.db', { upTo });
  return { getFirstSync: <T>(sql: string) => (sqlite.prepare(sql).get() as T) ?? null };
};

it('knows a database that has had every migration', () => {
  expect(schemaIsCurrent(open())).toBe(true);
});

it('refuses one an update has not migrated yet', () => {
  expect(schemaIsCurrent(open(5))).toBe(false);
});

it('refuses one that was never opened', () => {
  expect(
    schemaIsCurrent({
      getFirstSync: () => {
        throw new Error('no such table');
      },
    })
  ).toBe(false);
});
