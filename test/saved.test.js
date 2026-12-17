import test from 'node:test';
import assert from 'node:assert/strict';
import { savedRounds } from '../lib/saved.js';

test('resultados salvos se limitam ao evento configurado e às baterias encerradas', () => {
  const entry = { eventId: '5116', heat: { name: 'Round 1 - Heat 3', status: 'over' } };
  const cache = [entry, { ...entry, eventId: '1000' }, { ...entry, heat: {status:'active'} }];
  assert.deepEqual(savedRounds('777', cache), []);
  const events = savedRounds('557335', cache);
  assert.equal(events.length, 1);
  assert.equal(events[0].rounds[0].name, 'Round 1');
  assert.deepEqual(events[0].rounds[0].heats, [{ ...entry.heat, eventId: '5116', heatNumber: 3 }]);
  assert.equal(entry.heat.eventId, undefined);
});
