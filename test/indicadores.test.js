const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const I = require('../indicadores');

const em = (dia, h = 9, m = 0) => new Date(`${dia}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`).getTime();
function banco() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE setores (id INTEGER PRIMARY KEY, nome TEXT); CREATE TABLE impressoras (id INTEGER PRIMARY KEY, setor_id INT, nome TEXT);
    CREATE TABLE maquina_impressoras (maquina_id INT, impressora_id INT); INSERT INTO setores VALUES (1,'UTI'),(2,'Recepção');
    INSERT INTO impressoras VALUES (1,1,'A'),(2,2,'B'); INSERT INTO maquina_impressoras VALUES (1,1),(2,1),(3,2);` + I.SQL);
  return db;
}
const imp = (id, setor_id = id, ip = '10.0.0.' + id) => ({ id, setor_id, ip });
const info = (paginas, toner = 80, serie = 'S') => ({ paginas, serie, suprimentos: [{ nome: 'Toner', pct: toner }, { nome: 'Cilindro', pct: 90 }] });
const dias = (db, id = 1) => db.prepare('SELECT dia, SUM(paginas) n FROM impressoes_dia WHERE impressora_id = ? GROUP BY dia ORDER BY dia').all(id).map(x => x.n);
const tipos = db => db.prepare('SELECT tipo FROM anomalias ORDER BY tipo').all().map(x => x.tipo);
// n dias com leituras às 7h e às 8h; devolve o contador final
function usar(db, id, inicio, n, porDia, c = 1000) { I.registrar(db, imp(id), info(c), em(inicio, 6)); for (let d = 0; d < n; d++) { const dia = I.somar(inicio, d); I.registrar(db, imp(id), info(c), em(dia, 7)); c += porDia(d); I.registrar(db, imp(id), info(c), em(dia, 8)); } return c; }

test('conta a diferença entre leituras e ignora troca de aparelho', () => {
  const db = banco();
  I.registrar(db, imp(1), info(5000), em('2026-03-02', 8)); assert.deepEqual(dias(db), [0]); // a primeira leitura é só o ponto de partida
  I.registrar(db, imp(1), info(5030), em('2026-03-02', 9)); I.registrar(db, imp(1), info(5040), em('2026-03-02', 10)); assert.deepEqual(dias(db), [40]);
  I.registrar(db, imp(1), info(5300, 80, 'OUTRA'), em('2026-03-02', 11)); I.registrar(db, imp(1), info(10, 80, 'OUTRA'), em('2026-03-02', 12)); assert.deepEqual(dias(db), [40]);
  I.registrar(db, imp(1), info(15, 80, 'OUTRA'), em('2026-03-02', 13)); assert.deepEqual(dias(db), [45]);
  I.registrar(db, imp(1), info(900000, 80, 'OUTRA'), em('2026-03-02', 13, 5)); assert.deepEqual(dias(db), [45]); // leitura impossível
});
test('dias sem leitura são divididos e não viram anomalia', () => {
  const db = banco();
  I.registrar(db, imp(1), info(0 + 1000), em('2026-03-02', 9)); I.registrar(db, imp(1), info(2001), em('2026-03-06', 9));
  assert.deepEqual(dias(db), [201, 200, 200, 200, 200]); assert.deepEqual(tipos(db), []);
  assert.equal(I.resumo(db, { hoje: '2026-03-06' }).estimado, true);
});
test('compara cada setor com a própria média, nos mesmos dias da semana', () => {
  const db = banco(); // 2026-03-01 é domingo
  usar(db, 1, '2026-03-01', 25, d => d >= 22 ? 60 : 100); usar(db, 2, '2026-03-01', 25, d => d >= 22 ? 20 : 10);
  const r = I.resumo(db, { hoje: '2026-03-25' }); // quarta: segunda e terça completas
  assert.deepEqual([r.ini, r.fim, r.aberto, r.completos, r.total, r.hoje], ['2026-03-23', '2026-03-29', true, 2, 240, 80]);
  assert.deepEqual(r.setores.map(s => [s.nome, s.paginas, s.media, s.variacao, s.porPc]), [['UTI', 180, 200, -40, 90], ['Recepção', 60, 20, 100, 60]]);
  const f = I.resumo(db, { dia: '2026-03-18', hoje: '2026-03-25' });
  assert.deepEqual([f.ini, f.aberto, f.proximo, f.setores[0].paginas, f.setores[0].media, f.setores[0].variacao], ['2026-03-16', false, '2026-03-23', 700, 700, 0]);
});
test('impressora nova ou excluída não distorce a comparação do setor', () => {
  const db = banco(); usar(db, 1, '2026-03-01', 17, () => 100);
  db.exec("INSERT INTO impressoras VALUES (3,1,'C')");
  let c = 1000; for (const d of ['2026-03-16', '2026-03-17']) { I.registrar(db, imp(3, 1), info(c), em(d, 7)); c += 500; I.registrar(db, imp(3, 1), info(c), em(d, 8)); }
  let s = I.resumo(db, { hoje: '2026-03-18' }).setores[0]; assert.deepEqual([s.paginas, s.variacao], [1200, 0]);
  I.excluirImpressora(db, 1); db.exec('DELETE FROM impressoras WHERE id = 1'); I.excluirImpressora(db, 3);
  s = I.resumo(db, { hoje: '2026-03-18' }).setores[0]; assert.deepEqual([s.paginas, s.variacao, s.impressoras.length], [1200, null, 2]);
});
test('mês: usa a média por dia, então meses de tamanhos diferentes são comparáveis', () => {
  const db = banco(); usar(db, 1, '2026-01-31', 60, () => 100);
  const r = I.resumo(db, { periodo: 'mes', dia: '2026-03-10', hoje: '2026-04-02' });
  assert.deepEqual([r.ini, r.fim, r.total, r.setores[0].media, r.setores[0].variacao], ['2026-03-01', '2026-03-31', 3100, 3100, 0]);
});
test('uso normal não gera anomalia; dia, hora e toner fora do padrão geram', () => {
  const db = banco(); let c = usar(db, 1, '2026-03-02', 25, d => 90 + d % 5 * 10); assert.deepEqual(tipos(db), []);
  I.registrar(db, imp(1), info(c, 80), em('2026-03-27', 7)); I.registrar(db, imp(1), info(c += 600, 60), em('2026-03-27', 8));
  assert.deepEqual(tipos(db), ['dia', 'hora', 'toner']);
  I.registrar(db, imp(1), info(c, 100), em('2026-03-28', 7)); I.registrar(db, imp(1), info(c + 5, 98), em('2026-03-28', 8)); // toner novo
  assert.equal(tipos(db).length, 3);
});
test('trocar o aparelho não parece queda de toner', () => {
  const db = banco(); I.registrar(db, imp(1), info(100, 90), em('2026-03-02', 8)); I.registrar(db, imp(1), info(900, 20, 'NOVA'), em('2026-03-02', 9)); assert.deepEqual(tipos(db), []);
});
test('queda de toner com poucas páginas pede para conferir o cartucho', () => {
  const db = banco(); I.registrar(db, imp(1), info(100, 70), em('2026-03-02', 8)); I.registrar(db, imp(1), info(110, 50), em('2026-03-02', 9));
  assert.match(db.prepare('SELECT texto FROM anomalias').get().texto, /de 70% para 50%.*com 10 páginas.*confira o cartucho/);
});
