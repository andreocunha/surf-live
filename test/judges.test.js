import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completePanel, createJudgeReader, trackWaves, acceptVotes } from '../lib/judges.js';
import { parseCurrentHeats, parseJudges } from '../lib/parse.js';
import { countedScores, standings } from '../public/standings.js';

import { createEvaluationTracker, discardedVotes, voteStatus } from '../public/judge-panel.js';

const panel = values => parseJudges({ content: values.map(value =>
  `<div class="judge-score"><span class="judge-score-point">${value ?? '–'}</span></div>`).join('') });
const first = panel([null, '7,5', 0, null, null]);
const last = panel([8, 7.5, 0, 8.1, 7.6]);

test('identifica a onda em avaliação sem nota e mantém os lugares dos juízes', () => {
  const html = `<section class="hot-heat hot-heat--heat-id-22 hot-heat--heat-status-active">
    <div class="hot-heat__athletes"><div class="hot-heat-athlete" data-athlete-id="912"></div></div>
    <div class="wave-scroller-wrap">
      <div class="wave-item"><span class="wave-number">6</span>
        <div class="wave" data-wave-id="6"><span class="wave-score">1.2</span></div></div>
      <div class="wave-item"><span class="wave-number">7</span>
        <div class="wave"><span data-tooltip="/wave-judges-scores?waveId=442" class="wave-score">...</span></div></div>
    </div></section>`;
  const {live} = parseCurrentHeats(html);
  const waves = live[0].athletes[0].waves;
  assert.equal(waves[0].id, '6');
  assert.deepEqual(waves[1], {id:'442', score:null, n:7, counted:false});
  assert.deepEqual(first.map(j => j.score), [null,7.5,0,null,null]);
  assert.equal(completePanel(first), false);
  assert.equal(completePanel(last), true);
  assert.ok(acceptVotes(first, last));
  assert.ok(!acceptVotes(first, first));
  assert.ok(!acceptVotes(first, []));
  assert.ok(!acceptVotes(last, first));
});

test('consulta parciais sem congelar a primeira resposta e só grava o painel oficial completo', async () => {
  const answers = [first, last, first, last, last];
  const cache = new Map();
  let saves = 0;
  const read = createJudgeReader(async () => answers.shift(), cache, () => saves++);
  assert.deepEqual(await Promise.all([read('1', null), read('1', null)]), [first, first]);
  assert.equal(await read('1', null), last);
  assert.equal(await read('1', 7.73), first);
  assert.equal(saves, 0);
  assert.equal(await read('1', 7.73), last);
  assert.equal(await read('1', 7.73), last);
  assert.equal(saves, 1);
  await read('1', 7.8);
  assert.equal(saves, 2);
  assert.equal(cache.get('1').score, 7.8);
});

test('descarta respostas atrasadas e limita o estado às baterias na água', () => {
  const heats = (id, score) => [{status:'active', athletes:[{waves:[{id, score}]}]}];
  const pending = trackWaves(heats('1', null), new Map(), {});
  const again = trackWaves(heats('1', null), pending.waves, {'1':first});
  assert.equal(again.waves.get('1'), pending.waves.get('1'));
  const final = trackWaves(heats('1', 7.73), again.waves, again.judges);
  assert.notEqual(final.waves.get('1'), pending.waves.get('1'));
  assert.equal(final.judges['1'], first);
  const corrected = trackWaves(heats('1', 7.8), final.waves, final.judges);
  assert.deepEqual(corrected.judges, {});
  const next = trackWaves(heats('2', null), final.waves, final.judges);
  assert.equal(next.waves.size, 1);
  assert.deepEqual(next.judges, {});
});

test('mostra a dupla que conta no total e mantém a classificação oficial', () => {
  const waves = [1.3, 1.7, 4, 2.5, null].map((score, i) => ({score, counted: i >= 2}));
  assert.equal(countedScores({waves}), '4.00 + 2.50');
  assert.equal(countedScores({waves: [], counted: '8.00 + 1.93'}), '8.00 + 1.93');
  assert.equal(countedScores({waves: [{score: 0, counted: true}]}), '0.00');
  assert.equal(countedScores({waves: []}), '–');
  const athletes = [{place:2, total:9.60}, {place:1, total:9.60}];
  assert.equal(standings(athletes)[0].place, 1);
  assert.equal(athletes[0].place, 2);
});

test('recupera o identificador pendente da mesma bateria, atleta e número de onda', async () => {
  const { fillWaveIds } = await import('../lib/judges.js');
  const wave = { id:null, n:7, score:null };
  const heat = {id:'23', athletes:[{id:'1', waves:[wave]}]};
  const details = {id:'24', athletes:[
    {id:'2', waves:[{id:'71', n:7}]},
    {id:'1', waves:[{id:'67', n:6}, {id:'72', n:7}]},
  ]};
  fillWaveIds(heat, details);
  assert.equal(wave.id, null);
  fillWaveIds(heat, {...details, id:'23'});
  assert.equal(wave.id, '72');
});

test('uma resposta atrasada não reabre a avaliação nem reduz o total já publicado', async () => {
  const { retainPublishedScores } = await import('../lib/judges.js');
  const previous = {id:'22', athletes:[{id:'leo', total:8, counted:'8.00', place:1, situation:'Win By 1.50',
    waves:[{id:'2012953', n:1, score:8, counted:true}]}]};
  const pending = {id:'22', athletes:[{id:'leo', total:null, place:2, counted:'', waves:[{id:null,n:1,score:null}]}]};
  retainPublishedScores(pending, previous);
  assert.equal(pending.athletes[0].total, 8);
  assert.equal(pending.athletes[0].waves[0].score, 8);
  assert.equal(pending.athletes[0].waves[0].id, '2012953');
  const missing = {id:'22',athletes:[{id:'leo',waves:[]}]};
  retainPublishedScores(missing, previous);
  assert.equal(missing.athletes[0].waves[0].score, 8);
  const corrected = {id:'22',athletes:[{id:'leo',total:7.9,waves:[{id:'2012953',n:1,score:7.9}]}]};
  retainPublishedScores(corrected, previous);
  assert.equal(corrected.athletes[0].waves[0].score, 7.9);
  assert.equal(corrected.athletes[0].total, 7.9);
  const anotherHeat = {id:'23',athletes:[{id:'leo',waves:[]}]};
  retainPublishedScores(anotherHeat, previous);
  assert.equal(anotherHeat.athletes[0].waves.length, 0);
});

test('risca só uma máxima e uma mínima quando as cinco notas estão disponíveis', () => {
  assert.deepEqual(discardedVotes(first), []);
  assert.deepEqual(discardedVotes(last), [3, 2]);
  assert.deepEqual(discardedVotes(panel([8, 8, 8, 8, 8.5])), [4, 0]);
  assert.deepEqual(discardedVotes(panel([8, 8, 8, 8, 8])), [0, 1]);
  assert.deepEqual(discardedVotes(panel([2, 2, 1.8, 2.2, 1.8])), [3, 2]);
});

test('recolhe seis segundos após o quinto voto, mesmo se a média chegar no intervalo', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const expired = [];
  const tracker = createEvaluationTracker(id => expired.push(id));
  const old = {id: '1', score: 8};
  const wave = {id: '2', score: null};
  const next = {id: '3', score: null};
  const live = [{id: '22', status: 'active', athletes: [{waves: [old, wave]}]}];
  tracker.update(live, {1: last, 2: first});
  t.mock.timers.tick(15000);
  assert.deepEqual([old, wave].filter(tracker.visible), [wave]);
  tracker.votes('2', last);
  t.mock.timers.tick(3500);
  wave.score = 7.73;
  live[0].athletes[0].waves.push(next);
  tracker.update(live, {1: last, 2: last});
  t.mock.timers.tick(2499);
  assert.deepEqual([old, wave, next].filter(tracker.visible), [wave, next]);
  t.mock.timers.tick(1);
  assert.deepEqual(expired, ['2']);
  tracker.update(live, {1: last, 2: last});
  assert.deepEqual([old, wave, next].filter(tracker.visible), [next]);
});

test('o painel também expira antes da média e não reaparece na oficialização', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const tracker = createEvaluationTracker(() => {});
  const wave = {id: '4', score: null};
  const live = [{id: '23', status: 'active', athletes: [{waves: [wave]}]}];
  tracker.update(live, {4: last});
  t.mock.timers.tick(6000);
  assert.equal(tracker.visible(wave), false);
  wave.score = 7.73;
  tracker.update(live, {4: last});
  assert.equal(tracker.visible(wave), false);
});

test('distingue a contagem parcial, o painel completo e a média oficial', () => {
  assert.equal(voteStatus(first, null), 'Em avaliação · 2/5');
  assert.equal(voteStatus(last, null), 'Aguardando nota oficial');
  assert.equal(voteStatus(last, 8), 'Nota oficial · 8.00');
});
