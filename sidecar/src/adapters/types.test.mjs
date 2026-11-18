import assert from 'node:assert/strict';
import test from 'node:test';
import { adapterContractFixture } from './types.fixture.ts';

test('adapter command fixture returns correlated ACKs for every command', async () => {
  const base = { account_id: 'account-01' };
  const acks = await Promise.all([
    adapterContractFixture.connect({ ...base, command_id: 'cmd-connect' }),
    adapterContractFixture.disconnect({ ...base, command_id: 'cmd-disconnect' }),
    adapterContractFixture.listGroups({ ...base, command_id: 'cmd-groups' }),
    adapterContractFixture.subscribe({ ...base, command_id: 'cmd-subscribe' }, () => undefined),
    adapterContractFixture.send({
      ...base,
      command_id: 'cmd-send',
      group_id: 'group-01',
      thread_id: 'thread-01',
      text: 'hello',
      idempotency_key: 'send-01',
    }),
    adapterContractFixture.health({ ...base, command_id: 'cmd-health' }),
  ]);
  assert.deepEqual(
    acks.map(({ command_id }) => command_id),
    ['cmd-connect', 'cmd-disconnect', 'cmd-groups', 'cmd-subscribe', 'cmd-send', 'cmd-health']
  );
  assert.ok(acks.every(({ command, ok }) => Boolean(command) && ok));
});
