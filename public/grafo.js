// Mapa: cada setor é um bloco com suas impressoras e PCs; as linhas ligam PC e impressora.
// Zoom na roda do mouse; arrastar move a tela; clicar seleciona.
window.Grafo = function (svg, onSelect) {
  const NS = 'http://www.w3.org/2000/svg';
  const at = (e, o) => { for (const k in o) e.setAttribute(k, o[k]); return e; };
  const mk = (tag, o = {}, texto) => { const e = at(document.createElementNS(NS, tag), o); if (texto != null) e.textContent = texto; return e; };
  const root = mk('g'); svg.replaceChildren(root);

  const CW = 118, CH = 30, G = 10, PAD = 16, TOPO = 44, VAO = 28, COLS = 3;
  let nos = new Map(), links = [], dim = { w: 1, h: 1 }, chave = '';
  let sel = null, hov = null, achados = null, pan = null, mexeu = false;
  const v = { x: 0, y: 0, k: 1 };

  const size = () => [svg.clientWidth || 800, svg.clientHeight || 500];
  const place = () => root.setAttribute('transform', `translate(${v.x} ${v.y}) scale(${v.k})`);
  const corta = (s, max) => s.length > max ? s.slice(0, max - 1) + '…' : s;

  function paint() {
    const a = hov || sel; let vivos = achados;
    if (a && nos.has(a)) {
      vivos = new Set([a]);
      for (const n of nos.values()) if (n.setor === a) vivos.add(n.id);
      for (const l of links) { if (l.a === a) vivos.add(l.b); if (l.b === a) vivos.add(l.a); }
    }
    for (const n of nos.values()) { n.el.classList.toggle('sel', n.id === sel); n.el.classList.toggle('dim', !!vivos && !vivos.has(n.id)); }
    for (const l of links) {
      const on = a ? l.a === a || l.b === a : false;
      l.el.classList.toggle('on', on); l.el.classList.toggle('dim', !!vivos && !on);
    }
  }

  // distribui os blocos na quantidade de colunas que melhor aproveita a tela
  function arrumar(blocos) {
    const [W, H] = size(); let melhor = null;
    for (let c = 1; c <= Math.max(1, blocos.length); c++) {
      const alt = Array(c).fill(0), pos = blocos.map(b => {
        const i = alt.indexOf(Math.min(...alt)), y = alt[i]; alt[i] += b.h + VAO; return [i, y];
      });
      const w = c * (blocos[0]?.w || 0) + (c - 1) * VAO, h = Math.max(...alt) - VAO, k = Math.min(W / w, H / h);
      if (!melhor || k > melhor.k) melhor = { k, pos, w, h };
    }
    return melhor;
  }

  function ajustar() {
    const [W, H] = size();
    v.k = Math.min(1.15, (W - 40) / dim.w, (H - 90) / dim.h); if (!(v.k > 0)) v.k = 1;
    v.x = (W - dim.w * v.k) / 2; v.y = Math.max(20, (H - 40 - dim.h * v.k) / 2); mexeu = false; place();
  }

  // o painel de detalhes abre por cima, à direita: traz o item clicado para a área livre
  function desviar() {
    const n = nos.get(sel); if (!n) return;
    const sobra = v.x + n.dir * v.k + 20 - (size()[0] - 300); if (sobra > 0) { v.x -= sobra; mexeu = true; place(); }
  }

  const idDe = e => e.target.closest?.('[data-id]')?.dataset.id || null;
  svg.addEventListener('pointerdown', e => { pan = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, id: idDe(e), andou: false }; svg.setPointerCapture(e.pointerId); });
  svg.addEventListener('pointermove', e => {
    if (!pan) { const id = idDe(e); if (id !== hov) { hov = id; paint(); } return; }
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (Math.hypot(dx, dy) > 4) pan.andou = true;
    if (pan.andou) { v.x = pan.vx + dx; v.y = pan.vy + dy; mexeu = true; place(); }
  });
  svg.addEventListener('pointerup', () => { if (pan && !pan.andou) { sel = pan.id; paint(); onSelect(sel); desviar(); } pan = null; });
  svg.addEventListener('pointercancel', () => { pan = null; });
  svg.addEventListener('pointerleave', () => { hov = null; paint(); });
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const b = svg.getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top;
    const k = Math.min(3, Math.max(0.15, v.k * (e.deltaY < 0 ? 1.1 : 0.9)));
    v.x = mx - (mx - v.x) * k / v.k; v.y = my - (my - v.y) * k / v.k; v.k = k; mexeu = true; place();
  }, { passive: false });
  new ResizeObserver(() => { if (!mexeu && nos.size) ajustar(); }).observe(svg);

  return {
    svg,
    // grupos: [{id, label, itens: [{id, tipo: 'p'|'i', label, rede}]}]; ligacoes: [[idPc, idImpressora]]
    set({ grupos, ligacoes }) {
      nos = new Map(); links = []; hov = null;
      const fundo = mk('g'), gl = mk('g'), gn = mk('g'); root.replaceChildren(fundo, gl, gn);
      const blocos = grupos.map(g => {
        const imps = g.itens.filter(i => i.tipo === 'i'), pcs = g.itens.filter(i => i.tipo === 'p');
        const li = imps.length, lp = Math.ceil(pcs.length / COLS), linhas = li + lp;
        return { g, imps, pcs, li, w: COLS * CW + (COLS - 1) * G + PAD * 2, h: TOPO + Math.max(1, linhas) * (CH + G) - G + PAD + (li && lp ? G : 0) };
      });
      const lay = arrumar(blocos); dim = lay ? { w: lay.w, h: lay.h } : { w: 1, h: 1 };
      blocos.forEach((b, n) => {
        const x = lay.pos[n][0] * (b.w + VAO), y = lay.pos[n][1];
        const cx = mk('g', { class: 'bloco', 'data-id': b.g.id, transform: `translate(${x} ${y})` });
        cx.append(mk('rect', { width: b.w, height: b.h, rx: 6 }), mk('text', { x: PAD, y: 28 }, b.g.label));
        if (!b.g.itens.length) cx.append(mk('text', { x: PAD, y: TOPO + 18, class: 'nada' }, 'Nenhum item'));
        fundo.append(cx); nos.set(b.g.id, { id: b.g.id, el: cx, cx: x + b.w / 2, cy: y + b.h / 2, dir: x + b.w });
        const chip = (it, i, y0) => {
          const cols = it.tipo === 'i' ? 1 : COLS, w = it.tipo === 'i' ? CW * 2 + G : CW; // impressora: uma por linha, mais larga
          const px = x + PAD + (i % cols) * (CW + G), py = y + y0 + Math.floor(i / cols) * (CH + G);
          const el = mk('g', { class: `no ${it.tipo} ${it.rede}`, 'data-id': it.id, transform: `translate(${px} ${py})` });
          el.append(mk('title', {}, it.label), mk('rect', { width: w, height: CH, rx: 4 }), mk('circle', { cx: 13, cy: CH / 2, r: 4 }), mk('text', { x: 24, y: CH / 2 + 4 }, corta(it.label, it.tipo === 'i' ? 32 : 13)));
          gn.append(el); nos.set(it.id, { id: it.id, setor: b.g.id, el, cx: px + w / 2, cy: py + CH / 2, dir: px + w });
        };
        b.imps.forEach((it, i) => chip(it, i, TOPO));
        b.pcs.forEach((it, i) => chip(it, i, TOPO + b.li * (CH + G) + (b.li ? G : 0)));
      });
      for (const [a, b] of ligacoes) {
        const A = nos.get(a), B = nos.get(b); if (!A || !B) continue;
        const el = mk('line', { class: 'lk', x1: A.cx, y1: A.cy, x2: B.cx, y2: B.cy }); gl.append(el); links.push({ a, b, el });
      }
      const nova = [...nos.keys()].join(); if (nova !== chave) { chave = nova; ajustar(); }
      paint();
    },
    select(id) { sel = id && nos.has(id) ? id : null; paint(); },
    tem: id => nos.has(id),
    destacar(ids) { achados = ids; paint(); },
    focar(id) {
      const n = nos.get(id); if (!n) return;
      const [W, H] = size(); v.k = Math.max(v.k, 1); v.x = W / 2 - n.cx * v.k; v.y = H / 2 - n.cy * v.k; mexeu = true; place();
    },
    reset: ajustar
  };
};
