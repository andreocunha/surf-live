import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completePanel, createJudgeReader, trackWaves, acceptVotes } from '../lib/judges.js';
import { parseCurrentHeats, parseJudges } from '../lib/parse.js';
import { waveAverage, standings } from '../public/standings.js';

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

test('a média inclui zeros, ignora ondas pendentes e mantém a ordem oficial', () => {
  const waves = [0.27, 1.43, 7.83, 1.33, 1.77, null].map(score => ({score}));
  assert.equal(waveAverage(waves), 2.53);
  assert.equal(waveAverage([{score:0}, {score:1.25}]), 0.63);
  assert.equal(waveAverage([{score:null}]), null);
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
