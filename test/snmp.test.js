const { test } = require('node:test');
const assert = require('node:assert/strict');
const { interpretar } = require('../snmp-impressora');

// valores reais de uma Brother DCP-7065DN
const brother = () => ({
  estado: { '1.1': 3, '2.1': Buffer.from([0]) }, paginas: { '1.1': 25735 },
  suprimentos: { '5.1.1': 3, '5.1.2': 9, '6.1.1': Buffer.from('Black Toner Cartridge'), '6.1.2': Buffer.from('Drum Unit'), '8.1.1': -2, '8.1.2': 12000, '9.1.1': -3, '9.1.2': 8436 },
  bandejas: { '10.1.1': -3 }, visor: { '1.1': Buffer.from('Pilha  CÆpias:01', 'latin1') },
  brother: { 0: Buffer.from('6301040000000111010400000dec41010400001c20310104000000016f010400002580ff', 'hex') }, historico: {},
});

test('Brother: porcentagens batem com a página da impressora', () => {
  const r = interpretar(brother());
  assert.deepEqual(r.suprimentos.map(s => [s.nome, s.pct]), [['Toner', 96], ['Cilindro', 72]]);
  assert.deepEqual([r.situacao, r.papel, r.paginas, r.avisos.length, r.visor], ['Pronta', 'ok', 25735, 0, 'Pilha Cópias:01']);
});
test('avisos de falta de papel, toner e atolamento', () => {
  const t = brother(); t.estado['2.1'] = Buffer.from([0b01010100]);
  const r = interpretar(t); assert.deepEqual(r.avisos.map(a => a.texto), ['Sem papel', 'Trocar toner', 'Papel preso']); assert.equal(r.papel, 'vazio');
  const b = brother(); b.bandejas = { '10.1.1': 0, '10.1.2': 50 }; assert.equal(interpretar(b).papel, 'ok'); // uma bandeja vazia com outra cheia
  b.bandejas = { '10.1.1': 0 }; assert.equal(interpretar(b).avisos[0].texto, 'Sem papel');
});
test('impressora padrão colorida, sem campos Brother', () => {
  const s = {}; ['Black', 'Cyan'].forEach((c, i) => Object.assign(s, { [`5.1.${i + 1}`]: 21, [`6.1.${i + 1}`]: Buffer.from(c + ' Cartridge'), [`8.1.${i + 1}`]: 100, [`9.1.${i + 1}`]: i ? 8 : 55 }));
  const r = interpretar({ suprimentos: s });
  assert.deepEqual(r.suprimentos.map(x => [x.nome, x.pct]), [['Toner preto', 55], ['Toner ciano', 8]]);
  assert.deepEqual(r.avisos, [{ nivel: 'atencao', texto: 'Toner ciano acabando' }]);
});
test('impressora que só diz que ainda há toner', () => {
  const t = brother(); delete t.brother; assert.deepEqual(interpretar(t).suprimentos[0], { nome: 'Toner', pct: null, ok: true });
  assert.deepEqual(interpretar({}).suprimentos, []);
});
