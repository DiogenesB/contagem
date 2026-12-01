/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · CONCILIACAO.JS — o cérebro da inteligência do saldo

   Em vez de testar histórias uma atrás da outra e ficar com a primeira
   que "encaixa", concilia os dois lados como um extrato bancário:

     1. PONTO DE PARTIDA — volta no tempo desfazendo o que mudou no mapa
        (alteracoes) e no ERP (estoque_ref_mov, o filme do saldo) até o
        último momento em que os dois batiam. O que veio antes já está
        resolvido e não entra na conta.
     2. O FILME DEPOIS DELE — cada mudança dos dois lados, com o documento
        do ERP (nota, transferência, entrada) que explica cada queda ou
        subida do saldo.
     3. CASAR — nota ↔ expedição, transferência ↔ troca de armazém,
        entrada ↔ palete guardado. Contagem que limpa e refaz a vaga se
        anula sozinha.
     4. O QUE SOBRA SEM PAR É A EXPLICAÇÃO — e por construção soma
        exatamente a diferença de hoje.
     5. SIMULAR ANTES DE SUGERIR — aplica as correções numa cópia e
        confere se mapa e ERP ficam iguais; se não ficam, diz quanto falta.

   Depois, entre linhas (intelCruzar): a sobra de um lote que casa com
   a falta de outro (nota que saiu com outro lote, palete guardado com o
   lote ou o código errado, as duas pontas de uma transferência).

   Usa os dados que inteligencia.js já carrega (_intel.alt, _intel.mov,
   _intel.erp) e o mapa/ERP do Saldo mapeado (_sCalc, _sOcup).
   ═══════════════════════════════════════════════════════════════ */

const CC_TOL = v => Math.max(0.01, Math.abs(v) * 0.0005);
const ccIgual = (a, b, tol = 0.005) => Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * tol);
const ccKa = (cod, lote, arm) => `${iKc(cod, lote)}|${normalizarArmazem(arm)}`;
const ccDia = t => new Date(t - 3 * 36e5).toISOString().slice(0, 10);          // dia em Brasília
const ccHora = t => new Date(t).toLocaleTimeString('pt-BR', { hour:'2-digit', minute:'2-digit' });
const ccQ = (n, un) => iQ(Math.round(Math.abs(n) * 1000) / 1000, un);

/* ═══════════ 1. O FILME DO MAPA, por produto+lote+armazém ═══════════
   Cada alteração vira +/− quantidade no lugar certo. Quem mudou lote,
   código ou armazém tira de um lugar e põe no outro. A linha do mapa é
   seguida pelo ref_id, então a edição que não disse a quantidade de
   antes usa a da alteração anterior da mesma linha. Sem como saber,
   a quantidade fica null — a conciliação não atravessa esse ponto. */
function ccIndexarMapa(alts) {
  const porKa = new Map(), ultRef = new Map();
  const push = (ka, e) => (porKa.get(ka) || porKa.set(ka, []).get(ka)).push(e);
  for (const a of alts || []) {
    if (!a.codigo) continue;
    const t = iTs(a.created_at), ka = ccKa(a.codigo, a.lote, a.armazem);
    const qa = a.qtd_antes == null ? null : Number(a.qtd_antes) || 0;
    const qd = a.qtd_depois == null ? 0 : Number(a.qtd_depois) || 0;
    const rk = a.ref_id != null && a.ref_id !== '' ? `${a.tabela_ref || 'historico'}|${a.ref_id}` : null;
    const prev = rk ? ultRef.get(rk) : null;
    const obs = String(a.obs || '');
    const ev = (k, d, extra = {}) => push(k, { t, d, acao:a.acao, pos:a.posicao, quem:a.quem, obs, id:a.id, ...extra });
    let m;
    if (a.acao === 'moveu' || a.acao === 'retornou' || a.acao === 'separou' || a.acao === 'validou') {
      // muda a vaga, não o total do lote no armazém (a separação conta como mapeado)
    } else if ((m = /^\S+ \S+ do (\S+) viraram (\S+)/.exec(obs))) {
      // dividir: parte do palete virou outro armazém (a linha antiga fica no de origem)
      const sai = Math.max(0, (qa ?? 0) - qd) || (qa ?? 0);
      ev(ccKa(a.codigo, a.lote, m[1]), -sai, { mudou:true });
      ev(ccKa(a.codigo, a.lote, m[2]), +sai, { mudou:true });
    } else if (/(armaz[ée]m|lote|c[óo]digo) \S+ → \S+/i.test(obs)) {
      // trocou campo(s): o que era de lá passa a ser daqui
      let cod = a.codigo, lote = a.lote, arm = a.armazem;
      for (const x of obs.matchAll(/(armaz[ée]m|lote|c[óo]digo) (\S+) → (\S+)/gi)) {
        const campo = x[1].toLowerCase(), de = x[2] === 'vazio' ? '' : x[2];
        if (campo.startsWith('arm')) arm = de; else if (campo === 'lote') lote = de; else cod = de;
      }
      const ko = ccKa(cod, lote, arm);
      const antes = qa ?? prev?.q ?? qd;
      if (ko === ka) ev(ka, qd - antes);
      else { ev(ko, -antes, { mudou:true }); ev(ka, +qd, { mudou:true }); }
    } else if (a.acao === 'ocupou') {
      ev(ka, qd);
    } else if (prev && prev.ka !== ka) {
      // mudou lote/código/armazém sem dizer (edição antiga): segue a linha
      ev(prev.ka, -(qa ?? prev.q), { mudou:true });
      ev(ka, +qd, { mudou:true });
    } else if (qa != null) {
      ev(ka, qd - qa);
    } else if (prev) {
      ev(ka, qd - prev.q);
    } else {
      ev(ka, null);                                  // não dá para saber quanto mudou
    }
    if (rk) ultRef.set(rk, { ka, q:qd });
  }
  for (const v of porKa.values()) v.sort((a, b) => a.t - b.t);
  return porKa;
}

/* ═══════════ 2. O FILME DO ERP, com os documentos ═══════════ */
function ccSinalDoc(e) {
  return /^Sa/i.test(e.tipo_mov || '') ? -1 : /^Entr/i.test(e.tipo_mov || '') ? 1 : 0;
}
/* Que documentos explicam uma mudança do saldo: os do mesmo produto+lote
   +armazém entre a leitura anterior e esta cuja soma (com sinal) dá a
   mudança. Procura o menor conjunto que fecha; sem conjunto, nenhum. */
function ccDocsDa(ka, d, tIni, tFim, usados) {
  const cands = (_intel.erpKa?.get(ka) || [])
    .filter(e => !usados.has(e) && ccSinalDoc(e) && String(e.emissao).slice(0, 10) >= ccDia(tIni) && String(e.emissao).slice(0, 10) <= ccDia(tFim));
  if (!cands.length) return null;
  const val = e => ccSinalDoc(e) * (Number(e.quantidade) || 0);
  const tol = Math.max(0.01, Math.abs(d) * 0.002);
  const um = cands.find(e => Math.abs(val(e) - d) <= tol);
  if (um) return [um];
  if (cands.length <= 14) {
    let melhor = null;
    for (let mask = 1; mask < (1 << cands.length); mask++) {
      let s = 0, n = 0;
      for (let i = 0; i < cands.length; i++) if (mask & (1 << i)) { s += val(cands[i]); n++; }
      if (Math.abs(s - d) <= tol && (!melhor || n < melhor.n)) melhor = { mask, n };
    }
    if (melhor) return cands.filter((_, i) => melhor.mask & (1 << i));
  }
  const tudo = cands.reduce((s, e) => s + val(e), 0);
  return Math.abs(tudo - d) <= tol ? cands : null;
}

/* ═══════════ 3. PONTO DE PARTIDA de um produto+lote+armazém ═══════════ */
function ccPontoDePartida(ka, mapaAgora, erpAgora, extrasMapa = []) {
  const ini = _intel.movIni || 0;
  if (!ini) return { semFilme:true };
  const ev = [
    ...(_intel.mapKa?.get(ka) || []).map(e => ({ ...e, lado:'mapa' })),
    ...extrasMapa.map(e => ({ ...e, lado:'mapa' })),
    ...(_intel.porKa?.get(ka) || []).map(m => ({
      t:iTs(m.quando), d:(Number(m.saldo_depois) || 0) - (Number(m.saldo_antes) || 0), m, lado:'erp' })),
  ].filter(e => e.d !== 0).sort((a, b) => b.t - a.t);
  let mp = mapaAgora, ep = erpAgora;
  if (Math.abs(mp - ep) <= CC_TOL(ep)) return { igual:true };
  const depois = [];
  for (const e of ev) {
    if (e.t < ini) break;                             // antes do filme do ERP começar
    if (e.d == null) return { incerto:true, em:e.t, depois };
    depois.push(e);
    if (e.lado === 'mapa') mp -= e.d; else ep -= e.d;
    if (Math.abs(mp - ep) <= CC_TOL(ep)) return { ancora:e.t, valor:ep, depois:depois.reverse() };
  }
  return { semAncora:true };
}

/* ═══════════ 4. CASAR os eventos depois do ponto de partida ═══════════ */
function ccCasar(ka, depois) {
  const usados = new Set();
  const erp = [], mapa = [];
  let tAnt = null;
  for (const e of depois) {
    if (e.lado === 'erp') {
      e.docs = ccDocsDa(ka, e.d, tAnt ?? e.t - 3 * 864e5, e.t, usados);
      (e.docs || []).forEach(x => usados.add(x));
      erp.push(e); tAnt = e.t;
    } else mapa.push(e);
  }
  const par = new Set();
  // contagem que limpa e refaz, ajuste e desajuste: o mapa se anula sozinho
  for (const a of mapa) {
    if (par.has(a)) continue;
    const b = mapa.find(x => x !== a && !par.has(x) && Math.sign(x.d) === -Math.sign(a.d) && ccIgual(Math.abs(x.d), Math.abs(a.d)) && Math.abs(x.t - a.t) <= 3 * 864e5);
    if (b) { par.add(a); par.add(b); a.par = b; b.par = a; a.neutro = b.neutro = true; (a.t <= b.t ? b : a).sec = true; }
  }
  const livres = () => mapa.filter(m => !par.has(m));
  // ERP ↔ mapa, um para um (o mais perto no tempo)
  for (const e of erp) {
    const c = livres().filter(m => Math.sign(m.d) === Math.sign(e.d) && ccIgual(Math.abs(m.d), Math.abs(e.d)) && Math.abs(m.t - e.t) <= 10 * 864e5)
      .sort((x, y) => Math.abs(x.t - e.t) - Math.abs(y.t - e.t))[0];
    if (c) { par.add(e); par.add(c); e.par = c; c.par = e; c.sec = true; }
  }
  // um do ERP ↔ dois do mapa (e vice-versa)
  const doisQueSomam = (lista, alvo, t) => {
    for (let i = 0; i < lista.length; i++) for (let j = i + 1; j < lista.length; j++) {
      const a = lista[i], b = lista[j];
      if (Math.sign(a.d) === Math.sign(alvo) && Math.sign(b.d) === Math.sign(alvo) && ccIgual(a.d + b.d, alvo)
        && Math.abs(a.t - t) <= 10 * 864e5 && Math.abs(b.t - t) <= 10 * 864e5) return [a, b];
    }
    return null;
  };
  for (const e of erp.filter(x => !par.has(x))) {
    const ms = doisQueSomam(livres(), e.d, e.t);
    if (ms) { par.add(e); ms.forEach(m => { par.add(m); m.par = e; m.sec = true; }); e.par = ms[0]; e.par2 = ms[1]; }
  }
  for (const m of livres()) {
    const es = doisQueSomam(erp.filter(x => !par.has(x)), m.d, m.t);
    if (es) { par.add(m); es.forEach(e => { par.add(e); e.par = m; e.sec = true; }); m.par = es[0]; m.par2 = es[1]; }
  }
  return { evErp:erp, evMapa:mapa, soltosErp:erp.filter(e => !par.has(e)), soltosMapa:mapa.filter(m => !par.has(m)) };
}

/* ═══════════ 5. A LINHA INTEIRA (um ou mais armazéns) ═══════════ */
function ccMapaDaLinha(l, arm) {
  return l.itens.filter(r => normalizarArmazem(r.armazem) === arm).reduce((s, r) => s + (Number(r.quantidade) || 0), 0);
}
function ccErpDe(kc, arm) {
  const ref = typeof linhasDeReferencia === 'function' ? linhasDeReferencia() : [];
  let s = 0;
  for (const r of ref) if (normalizarArmazem(r.armazem) === arm && iKc(r.codigo, r.lote) === kc) s += Number(r.saldo) || 0;
  return s;
}
function ccMapaDe(kc, arm) {
  let s = 0;
  for (const [pos, itens] of Object.entries(typeof _sOcup !== 'undefined' ? _sOcup || {} : {}))
    for (const r of itens) if (!r._foraDoErp && normalizarArmazem(r.armazem) === arm && iKc(r.codigo, r.lote) === kc) s += Number(r.quantidade) || 0;
  return s;
}
/* Coisas que mudam o mapa do Saldo sem estar nas Alterações: separado que
   o ERP já faturou (sai da conta antes do OK do separador) e contagem
   ainda pendente de validação (troca o que estava na vaga). */
function ccExtrasMapa(l, arm) {
  const out = [];
  for (const r of (typeof _sOcup !== 'undefined' && typeof SALDO_SEP !== 'undefined' && _sOcup?.[SALDO_SEP]) || []) {
    if (!r._foraDoErp || iKc(r.codigo, r.lote) !== l.kc || normalizarArmazem(r.armazem) !== arm) continue;
    const t = r._nf?.emissao ? new Date(`${r._nf.emissao}T18:00:00`).getTime() : (iTs(r._sepErp?.foto) || Date.now());
    out.push({ t:Math.min(t, Date.now()), d:-(Number(r.quantidade) || 0), acao:'faturado na separação', pos:SALDO_SEP, virtual:true,
      obs:r._nf?.nf ? `NF ${r._nf.nf}` : 'o ERP já tirou', quem:r.separado_por });
  }
  for (const r of l.itens) {
    if (!r.pend || normalizarArmazem(r.armazem) !== arm) continue;
    const d = (Number(r.quantidade) || 0) - (Number(r._antesPend) || 0);
    if (Math.abs(d) > 0.001) out.push({ t:iTs(r.created_at), d, acao:'contagem pendente', pos:r.pos, virtual:true, pend:true });
  }
  return out;
}

/* O que cada evento sem par quer dizer, com a ação que acerta o mapa. */
function ccExplicar(e, arm, ctx) {
  const { l, un } = ctx;
  const q = Math.abs(e.d);
  const fotoArm = (typeof _refInfo !== 'undefined' && _refInfo?.porArm?.[arm]?.quando) || null;
  if (e.lado === 'erp') {
    const docs = e.docs || [];
    const nfs = docs.filter(x => x.tipo_mov === 'Saída');
    const trs = docs.filter(x => x.tipo_mov === 'Saída Interna');
    const ents = docs.filter(x => /^Entr/.test(x.tipo_mov));
    if (e.d < 0 && nfs.length && !trs.length) return { tipo:'nf', q, arm, t:e.t, e, docs:nfs,
      txt:`<b>${ccQ(q, un)}</b> saíram do ${esc(arm)} na ${nfs.length > 1 ? 'NFs' : 'NF'} ${nfs.map(x => `<b>${esc(x.nf || '—')}</b>`).join(', ')}` +
        `${nfs[0].cli_nome ? ` para ${esc(nfs[0].cli_nome)}${nfs[0].cli_uf ? '/' + esc(nfs[0].cli_uf) : ''}` : ''}${nfs[0].tes_desc ? ` (${esc(String(nfs[0].tes_desc).toLowerCase())})` : ''} em ${iDia(nfs[0])}, e ninguém expediu no mapa` };
    if (e.d < 0 && trs.length && !nfs.length) {
      const para = [...new Set(trs.map(x => iPar(x)?.arm).filter(a => a && a !== arm))];
      return { tipo:'transf-saiu', q, arm, para:para.length === 1 ? para[0] : null, t:e.t, e, docs:trs,
        txt:para.length ? `<b>${ccQ(q, un)}</b> transferidos no ERP do ${esc(arm)} para o <b>${esc(para.join(', '))}</b>${nomeArmazem(para[0]) ? ` (${esc(nomeArmazem(para[0]).toLowerCase())})` : ''} em ${iDia(trs[0])} · doc ${trs.map(x => esc(x.nf || '—')).join(', ')}${trs[0].usuario ? ` por ${esc(trs[0].usuario)}` : ''}; no mapa continua ${esc(arm)}`
          : `<b>${ccQ(q, un)}</b> saíram do ${esc(arm)} no ERP por movimento interno (doc ${trs.map(x => esc(x.nf || '—')).join(', ')}${trs[0].usuario ? ` por ${esc(trs[0].usuario)}` : ''}) em ${iDia(trs[0])} e o mapa não acompanhou` };
    }
    if (e.d < 0 && docs.length) return { tipo:'erp-saiu', q, arm, t:e.t, e, docs,
      txt:`<b>${ccQ(q, un)}</b> saíram do ${esc(arm)} no ERP (${docs.map(x => `${esc(x.tipo_mov)} ${esc(x.nf || '—')}`).join(', ')}) e o mapa não acompanhou` };
    if (e.d < 0) return { tipo:'erp-saiu', q, arm, t:e.t, e, semDoc:true,
      txt:`o saldo do ERP no ${esc(arm)} caiu <b>${ccQ(q, un)}</b> na leitura de ${fmtTS(new Date(e.t).toISOString())} e o mapa não acompanhou — o documento ainda não chegou nas movimentações` };
    if (ents.length) {
      const de = ents.filter(x => x.tipo_mov === 'Entrada Interna').map(x => iPar(x)?.arm).filter(a => a && a !== arm);
      return { tipo:de.length ? 'transf-entrou' : 'entrou', q, arm, de:de[0] || null, t:e.t, e, docs:ents,
        txt:de.length ? `<b>${ccQ(q, un)}</b> chegaram ao ${esc(arm)} por transferência do <b>${esc(de[0])}</b> no ERP em ${iDia(ents[0])} (doc ${esc(ents[0].nf || '—')}) e ninguém mapeou como ${esc(arm)}`
          : `<b>${ccQ(q, un)}</b> entraram no ${esc(arm)} no ERP em ${iDia(ents[0])} (${esc(String(ents[0].tipo_mov).toLowerCase())}${ents[0].tes_desc ? ` · TES ${esc(String(ents[0].tes_desc).toLowerCase())}` : ''}${ents[0].nf ? ` · doc ${ents.map(x => esc(x.nf || '—')).join(', ')}` : ''}) e ninguém guardou no mapa` };
    }
    return { tipo:'entrou', q, arm, t:e.t, e, semDoc:true,
      txt:`o saldo do ERP no ${esc(arm)} subiu <b>${ccQ(q, un)}</b> na leitura de ${fmtTS(new Date(e.t).toISOString())} e ninguém guardou no mapa — o documento ainda não chegou nas movimentações` };
  }
  // lado do mapa
  const quando = `${fmtTS(new Date(e.t).toISOString())}${e.quem ? ` por ${esc(e.quem)}` : ''}`;
  const depoisDaFoto = fotoArm && e.t > iTs(fotoArm);
  if (e.pend) return { tipo:'pendente', q, arm, t:e.t, e, aguarda:true,
    txt:`contagem de ${e.d > 0 ? '+' : '−'}${ccQ(q, un)} em ${esc(e.pos || '—')} ainda pendente de validação` };
  if (e.d < 0) return { tipo:depoisDaFoto ? 'mapa-saiu-depois' : 'mapa-saiu', q, arm, t:e.t, e, aguarda:depoisDaFoto,
    txt:`<b>${ccQ(q, un)}</b> ${e.acao === 'expediu' ? 'expedidos' : e.acao === 'faturado na separação' ? 'faturados na separação' : `tirados (${esc(e.acao)})`} do mapa em ${esc(e.pos || '—')} em ${quando}` +
      (depoisDaFoto ? ', depois da última leitura do ERP' : ', e o ERP não baixou') };
  return { tipo:depoisDaFoto ? 'mapa-depois' : 'mapa-entrou', q, arm, t:e.t, e, aguarda:depoisDaFoto,
    txt:`<b>${ccQ(q, un)}</b> ${e.acao === 'ocupou' ? 'guardados' : `acrescentados (${esc(e.acao)})`} no mapa em ${esc(e.pos || '—')} em ${quando}` +
      (depoisDaFoto ? ', depois da última leitura do ERP' : ', sem entrada no ERP') };
}

/* Concilia uma linha do Mapa × sistema. Devolve null quando não dá
   (sem filme, sem ponto de partida ou com alteração sem quantidade) —
   aí a inteligência usa as regras antigas. */
function ccConciliarLinha(l) {
  if (!_intel.mapKa || !_intel.porKa) return null;
  const arms = [...new Set([...l.armsMapa, ...l.armsSis].map(normalizarArmazem).filter(Boolean))];
  if (!arms.length) return null;
  const porArm = [];
  for (const arm of arms) {
    const ka = `${l.kc}|${arm}`;
    const mapa = ccMapaDaLinha(l, arm), erp = ccErpDe(l.kc, arm);
    const extras = ccExtrasMapa(l, arm);
    const p = ccPontoDePartida(ka, mapa, erp, extras);
    if (p.igual) continue;
    if (!p.ancora) return null;
    porArm.push({ arm, ka, mapa, erp, partida:p, ...ccCasar(ka, p.depois) });
  }
  if (!porArm.length) return null;
  return { l, porArm };
}

/* ═══════════ O CARTÃO ═══════════ */
function intelConciliarLinha(l, ctx) {
  const c = ccConciliarLinha(l);
  if (!c) return null;
  const { base, un, vagasTxt } = ctx;
  const itens = [];
  for (const x of c.porArm) {
    for (const e of x.soltosErp) itens.push(ccExplicar(e, x.arm, { l, un }));
    for (const e of x.soltosMapa) itens.push(ccExplicar(e, x.arm, { l, un }));
  }
  if (!itens.length) return null;

  // As duas pontas da mesma transferência dentro da linha viram uma só:
  // saiu de um armazém e entrou a mesma quantidade em outro, no mesmo dia
  // (mesmo que o ERP registre a origem por um terceiro armazém).
  for (const s of itens.filter(i => (i.tipo === 'transf-saiu' || i.tipo === 'erp-saiu') && i.e.lado === 'erp')) {
    const ent = itens.find(i => !i.usado && (i.tipo === 'transf-entrou' || i.tipo === 'entrou') && i.e.lado === 'erp' && i.arm !== s.arm
      && (!s.para || s.para === i.arm) && ccIgual(i.q, s.q) && Math.abs(i.t - s.t) <= 1.5 * 864e5);
    if (!ent) continue;
    ent.usado = true; s.dentro = true;
    if (!s.para || s.tipo !== 'transf-saiu') {
      s.tipo = 'transf-saiu'; s.para = ent.arm;
      const docs = [...(s.docs || []), ...(ent.docs || [])];
      s.txt = `<b>${ccQ(s.q, un)}</b> passaram no ERP do ${esc(s.arm)} para o <b>${esc(ent.arm)}</b>${nomeArmazem(ent.arm) ? ` (${esc(nomeArmazem(ent.arm).toLowerCase())})` : ''} em ${fmtTS(new Date(ent.t).toISOString())}` +
        `${docs.length ? ` · doc ${[...new Set(docs.map(x => x.nf).filter(Boolean))].map(esc).join(', ')}` : ''}; no mapa continua ${esc(s.arm)}`;
    }
  }
  const lista = itens.filter(i => !i.usado).sort((a, b) => a.t - b.t);

  // Ações, já simuladas: quanto cada uma muda o mapa de cada armazém.
  const acoes = [], efeito = {};
  const soma = (arm, d) => { efeito[arm] = (efeito[arm] || 0) + d; };
  const r3 = n => Math.round(n * 1000) / 1000;
  for (const i of lista) {
    if (i.tipo === 'nf' || (i.tipo === 'erp-saiu' && !i.semDoc)) {
      const nf = i.docs?.[0]?.nf;
      acoes.push({ rot:`Expedir ${num(r3(i.q))} ${un} do ${i.arm}${nf ? ` (NF ${nf})` : ''}`, op:'baixar', qtd:i.q, armDe:i.arm, gestor:true });
      soma(i.arm, -i.q);
    } else if (i.tipo === 'erp-saiu') {
      acoes.push({ rot:`Baixar ${num(r3(i.q))} ${un} do ${i.arm}`, op:'baixar', qtd:i.q, armDe:i.arm, gestor:true, fraca:true });
      soma(i.arm, -i.q);
    } else if (i.tipo === 'transf-saiu' && i.para) {
      // O que chegou no destino e ainda não está mapeado lá: muda de armazém.
      // O resto já saiu de lá (nota): expede.
      const livre = i.dentro ? i.q : Math.max(0, ccErpDe(l.kc, i.para) - ccMapaDe(l.kc, i.para));
      const qM = Math.min(i.q, livre), qB = i.q - qM;
      if (qM > 0.001) { acoes.push({ rot:`Mudar ${num(r3(qM))} ${un} do ${i.arm} para o ${i.para}`, op:'dividir', qtd:qM, arm:i.para, armDe:i.arm, gestor:true }); soma(i.arm, -qM); soma(i.para, +qM); }
      if (qB > 0.001) {
        const nfsB = (_intel.erpKa?.get(`${l.kc}|${i.para}`) || []).filter(x => x.tipo_mov === 'Saída' && iErpTs(x) >= i.t - 864e5);
        i.txt += ` — e do ${esc(i.para)} ${ccQ(qB, un)} já saíram${nfsB.length ? ` na NF ${nfsB.slice(0, 2).map(x => esc(x.nf || '—')).join(', ')}` : ''}`;
        acoes.push({ rot:`Expedir ${num(r3(qB))} ${un} do ${i.arm} (saiu pelo ${i.para}${nfsB[0]?.nf ? `, NF ${nfsB[0].nf}` : ''})`, op:'baixar', qtd:qB, armDe:i.arm, gestor:true });
        soma(i.arm, -qB);
      }
    }
  }
  // Simulação: depois das ações, cada armazém da linha bate?
  const resta = c.porArm.map(x => ({ arm:x.arm, dif:r3(x.mapa + (efeito[x.arm] || 0) - x.erp) }));
  const fecha = resta.every(x => Math.abs(x.dif) <= CC_TOL(x.dif));
  const restaTxt = resta.filter(x => Math.abs(x.dif) > CC_TOL(x.dif))
    .map(x => `${x.dif > 0 ? 'sobra' : 'falta'} ${ccQ(x.dif, un)} no ${esc(x.arm)}`).join(', ');

  // Tipo e certeza
  const peso = t => lista.filter(i => i.tipo === t).reduce((s, i) => s + i.q, 0);
  const tipos = [...new Set(lista.map(i => i.tipo))];
  const dom = tipos.sort((a, b) => peso(b) - peso(a))[0];
  const TIPO = { 'nf':'saiu-nao-baixou', 'erp-saiu':'saiu-nao-baixou', 'transf-saiu':'armazem-erp', 'entrou':'producao-nova', 'transf-entrou':'armazem-erp',
    'mapa-saiu':'erp-nao-baixou', 'mapa-saiu-depois':'erp-nao-baixou', 'mapa-depois':'mapeado-depois', 'mapa-entrou':'sobra', 'pendente':'mapeado-depois' };
  let tipo = TIPO[dom] || 'sobra';
  if (dom === 'transf-saiu' && acoes.some(a => a.op === 'baixar')) tipo = 'transf-faturado';
  let conf = lista.every(i => i.docs?.length || i.aguarda) ? 95 : lista.some(i => i.semDoc) ? 84 : 88;
  if (lista.length === 1 && lista[0].docs?.length) conf += 3;
  conf -= Math.min(15, Math.max(0, lista.length - 2) * 3);
  if (lista.some(i => i.tipo === 'pendente')) conf -= 8;
  const ultT = Math.max(...lista.map(i => i.t));
  const todosAguardam = lista.every(i => i.aguarda);
  const dentro = !iPassouTolerancia(ultT);
  const grupo = todosAguardam || dentro ? 'aguardando' : 'arrumar';

  // Título
  const q = n => ccQ(n, un);
  const qDom = peso(dom), arm0 = lista.find(i => i.tipo === dom)?.arm || l.armsMapa[0] || '';
  const nfs0 = [...new Set(lista.filter(i => i.tipo === dom).flatMap(i => (i.docs || []).map(x => x.nf)).filter(Boolean))];
  const quandoTxt = dentro ? haQuanto(ultT) : '';
  const titulo = tipos.length > 1
    ? `${lista.length} coisas aconteceram depois que mapa e ERP batiam`
    : dom === 'nf' ? `Faturado na NF ${nfs0.slice(0, 2).map(esc).join(', ')}${quandoTxt ? ` ${quandoTxt}` : ''}: falta expedir ${q(qDom)} no mapa`
    : dom === 'erp-saiu' ? `Saiu ${q(qDom)} do ${esc(arm0)} no ERP${quandoTxt ? ` ${quandoTxt}` : ''} e o mapa não acompanhou`
    : dom === 'transf-saiu' ? (tipo === 'transf-faturado' ? `Transferido no ERP e já faturado: o mapa ficou com ${q(qDom)} no ${esc(arm0)}` : `Transferido no ERP para o ${esc(lista[0].para || '?')}: o mapa ficou no ${esc(arm0)}`)
    : dom === 'entrou' ? `Entrou ${q(qDom)} no ERP${quandoTxt ? ` ${quandoTxt}` : ''} e não foi guardado no mapa`
    : dom === 'transf-entrou' ? `Chegou ${q(qDom)} por transferência no ERP e ninguém mapeou como ${esc(arm0)}`
    : dom === 'mapa-saiu' ? `Saiu ${q(qDom)} do mapa e o ERP não baixou`
    : dom === 'mapa-saiu-depois' ? `Saiu ${q(qDom)} do mapa depois da última leitura do ERP: aguarde`
    : dom === 'mapa-depois' ? `Guardado ${q(qDom)} depois da última leitura do ERP: aguarde`
    : dom === 'pendente' ? `Contagem pendente de validação`
    : `${q(qDom)} guardados no mapa sem entrada no ERP`;

  // Texto: ponto de partida → o que aconteceu → agora
  const linhasTxt = [];
  for (const x of c.porArm) {
    const p = x.partida;
    linhasTxt.push(`<li class="cc-ini"><b>Ponto de partida:</b> até ${fmtTS(new Date(p.ancora).toISOString())} mapa e ERP batiam no ${esc(x.arm)} (${q(p.valor)}).</li>`);
    for (const e of [...x.evErp, ...x.evMapa].sort((a, b) => a.t - b.t)) {
      const solto = itens.find(i => i.e === e);
      if (solto) { linhasTxt.push(`<li class="${solto.usado ? 'cc-par' : 'cc-solto'}">${solto.usado ? '↳ ' : ''}${solto.txt}${solto.usado ? ' (a outra ponta da transferência acima)' : ''}.</li>`); continue; }
      if (e.sec || !e.par) continue;                        // cada par aparece uma vez
      linhasTxt.push(`<li class="cc-par">✓ ${ccParTxt(e, un)}</li>`);
    }
  }
  linhasTxt.push(`<li class="cc-agora"><b>Agora:</b> ${c.porArm.map(x => `mapa ${q(x.mapa)} × ERP ${q(x.erp)} no ${esc(x.arm)}`).join(' · ')}.</li>`);
  const a = base(tipo, conf, titulo, `<ol class="iv-passos cc-passos">${linhasTxt.join('')}</ol>`,
    { quando:new Date(ultT).toISOString(), grupo, conc:{ c, lista, fecha } });
  a.pistas.push(fecha
    ? (acoes.length ? 'Conferido: fazendo o que está nos botões, mapa e ERP ficam iguais.' : 'A diferença é exatamente o que está marcado acima.')
    : acoes.length ? `Fazendo o que está nos botões ainda fica ${restaTxt} — o resto precisa de conferência na vaga.` : `Falta resolver: ${restaTxt}.`);
  if (lista.some(i => i.tipo === 'entrou' || i.tipo === 'transf-entrou')) a.pistas.push('Mercadoria que entrou no ERP: procure o palete (produção, doca ou área de separação) e guarde no mapa.');
  if (lista.some(i => i.tipo === 'mapa-saiu')) a.pistas.push('Saiu do mapa sem nota: confira com o faturamento. Se o palete não saiu de verdade, ele voltou para o drive sem ser mapeado.');
  if (lista.some(i => i.tipo === 'mapa-entrou')) a.pistas.push('Guardado sem entrada no ERP: pode ser palete contado duas vezes, lote ou código errado na etiqueta, ou entrada que o ERP ainda não lançou.');
  if (dentro && !todosAguardam) a.pistas.push(`Vira tarefa ${fmtTS(new Date(iMaisUmDiaUtil(ultT)).toISOString())} se ninguém acertar.`);
  if (ctx.separado) a.pistas.push('Parte está na área de separação — expedir por lá (mapa → Pedidos separados).');
  acoes.sort((x, y) => (x.fraca ? 1 : 0) - (y.fraca ? 1 : 0));
  if (acoes.length) acoes[0].primaria = true;
  a.acoes.push(...acoes);
  if (lista.some(i => /entrou|mapa-saiu$/.test(i.tipo))) a.acoes.push({ rot:'Abrir o mapa', op:'mapa', primaria:!acoes.length && !todosAguardam });
  a.acoes.push({ rot:'Pedir recontagem', op:'recontagem', primaria:!a.acoes.some(x => x.primaria) && !todosAguardam });
  return a;
}
function ccParTxt(e, un) {
  const lado = x => {
    if (!x) return '';
    if (x.lado === 'erp') {
      const d = x.docs || [];
      return d.length ? d.map(y => `${y.tipo_mov === 'Saída' ? 'NF' : esc(y.tipo_mov)} ${esc(y.nf || '—')}`).join(' + ') + ` ${x.d > 0 ? '+' : '−'}${ccQ(x.d, un)} (${iDia(d[0])})`
        : `ERP ${x.d > 0 ? '+' : '−'}${ccQ(x.d, un)} (${fmtTS(new Date(x.t).toISOString())})`;
    }
    return `${esc(x.acao)} ${esc(x.pos || '')} ${x.d > 0 ? '+' : '−'}${ccQ(x.d, un)} (${fmtTS(new Date(x.t).toISOString())}${x.quem ? `, ${esc(x.quem)}` : ''})`;
  };
  if (e.neutro) return `<span class="cc-mute">${lado(e)} e ${lado(e.par)} se anulam</span>`;
  return `${lado(e)} ↔ ${lado(e.par)}${e.par2 ? ' + ' + lado(e.par2) : ''}`;
}

/* ═══════════ ENTRE LINHAS ═══════════
   O que sobrou sem par numa linha às vezes casa com o que sobrou em
   outra. Junta as duas num cartão só (e tira os dois avulsos). */
function intelCruzar(out) {
  _intel.cruz = new Map();
  const comConc = out.filter(a => a.conc?.lista?.length && a.l);
  const soltos = comConc.flatMap(a => a.conc.lista.map(i => ({ i, a, l:a.l })));
  const tirar = new Set(), novos = [];
  const mesmoProduto = (x, y) => normalizarCodigo(x.l.cod) === normalizarCodigo(y.l.cod);
  const perto = (x, y, dias) => Math.abs(x.i.t - y.i.t) <= dias * 864e5;
  const usado = new Set();
  const pegar = (filtroA, filtroB, cond) => {
    for (const x of soltos.filter(s => filtroA(s.i) && !usado.has(s))) {
      const y = soltos.find(s => s !== x && s.a !== x.a && !usado.has(s) && filtroB(s.i) && cond(x, s) && ccIgual(s.i.q, x.i.q));
      if (y) { usado.add(x); usado.add(y); return [x, y]; }
    }
    return null;
  };
  let par;
  // (a) as duas pontas da mesma transferência, em linhas separadas
  while ((par = pegar(i => i.tipo === 'transf-saiu', i => i.tipo === 'transf-entrou',
    (x, y) => x.l.kc === y.l.kc && x.i.para === y.i.arm && y.i.de === x.i.arm))) {
    const [x, y] = par;
    x.a.pistas.push(`No ${esc(y.i.arm)} este lote aparece faltando ${ccQ(y.i.q, x.l.un)}: é a outra ponta desta transferência. Mudando aqui, as duas linhas fecham.`);
    tirar.add(y.a);
  }
  // (b) expedido um lote no mapa, mas a nota baixou outro lote do mesmo produto
  while ((par = pegar(i => i.tipo === 'mapa-saiu', i => i.tipo === 'nf',
    (x, y) => mesmoProduto(x, y) && x.l.lote !== y.l.lote && perto(x, y, 4)))) {
    const [x, y] = par, un = x.l.un || '';
    const nf = y.i.docs?.[0]?.nf || '—';
    const a = x.a;
    const n = { ...a, tipo:'lote-trocado', conf:Math.round(88 * intelFator('lote-trocado')), grupo:'arrumar', l2:y.l,
      titulo:`Lote trocado na expedição: no mapa saiu o ${esc(x.l.lote)}, a NF ${esc(nf)} baixou o ${esc(y.l.lote)}`,
      txt:`Em ${fmtTS(new Date(x.i.t).toISOString())} foram expedidos <b>${ccQ(x.i.q, un)}</b> do lote <b>${esc(x.l.lote)}</b> no mapa (${esc(x.i.e.pos || '—')}). ` +
        `Na mesma época a NF <b>${esc(nf)}</b> tirou <b>${ccQ(y.i.q, un)}</b> do lote <b>${esc(y.l.lote)}</b> no ERP. Por isso o ${esc(x.l.lote)} falta no mapa e o ${esc(y.l.lote)} sobra — a mesma quantidade.`,
      pistas:['Descubra qual lote saiu de verdade: se foi o da nota, troque no mapa (o outro voltou para a vaga); se foi o do mapa, o faturamento precisa corrigir o lote da nota.'],
      acoes:[{ rot:'Pedir recontagem', op:'recontagem', primaria:true }, { rot:`Ver o ${y.l.lote}`, op:'lote', lote:y.l.lote }] };
    tirar.add(x.a); tirar.add(y.a); novos.push(n); _intel.cruz.set(x.l.k, n); _intel.cruz.set(y.l.k, n);
  }
  // (c) guardado com o lote errado: o mapa ganhou um lote, o ERP recebeu outro do mesmo produto
  while ((par = pegar(i => i.tipo === 'mapa-entrou', i => i.tipo === 'entrou',
    (x, y) => mesmoProduto(x, y) && x.l.lote !== y.l.lote && perto(x, y, 5)))) {
    const [x, y] = par, un = x.l.un || '';
    const tudo = ccIgual(x.l.mapa, x.i.q);
    const n = { ...x.a, tipo:'lote-digitado', conf:Math.round(90 * intelFator('lote-digitado')), grupo:'arrumar', l2:y.l,
      titulo:`Guardado com o lote errado: o certo deve ser ${esc(y.l.lote)}`,
      txt:`Em ${fmtTS(new Date(x.i.t).toISOString())} foram guardados <b>${ccQ(x.i.q, un)}</b> do lote <b>${esc(x.l.lote)}</b> em ${esc(x.i.e.pos || '—')}${x.i.e.quem ? ` por ${esc(x.i.e.quem)}` : ''}, sem entrada desse lote no ERP. ` +
        `Na mesma época entrou <b>${ccQ(y.i.q, un)}</b> do lote <b>${esc(y.l.lote)}</b> no ${esc(y.i.arm)} e ninguém guardou.`,
      pistas:['Mesma quantidade, mesmo produto, mesma época.', tudo ? 'Trocando o lote no mapa, as duas linhas fecham.' : `O mapa tem mais do ${esc(x.l.lote)} do que esse palete — confira a vaga antes de trocar.`],
      acoes:[...(tudo ? [{ rot:`Trocar o lote para ${y.l.lote}`, op:'campo', campo:'lote', novo:y.l.lote, primaria:true }] : []), { rot:'Pedir recontagem', op:'recontagem', primaria:!tudo }] };
    tirar.add(x.a); tirar.add(y.a); novos.push(n); _intel.cruz.set(x.l.k, n); _intel.cruz.set(y.l.k, n);
  }
  // (d) guardado com o código errado: mesmo lote, outro produto
  while ((par = pegar(i => i.tipo === 'mapa-entrou', i => i.tipo === 'entrou',
    (x, y) => !mesmoProduto(x, y) && chave(x.l.lote) === chave(y.l.lote) && perto(x, y, 5)))) {
    const [x, y] = par, un = x.l.un || '';
    const tudo = ccIgual(x.l.mapa, x.i.q);
    const nome = nomeCurtoSaldo(y.l.produto);
    const n = { ...x.a, tipo:'codigo-errado', conf:Math.round(90 * intelFator('codigo-errado')), grupo:'arrumar', l2:y.l,
      titulo:`Guardado com o código errado: o lote ${esc(x.l.lote)} é do ${esc(nome)}`,
      txt:`Em ${fmtTS(new Date(x.i.t).toISOString())} foram guardados <b>${ccQ(x.i.q, un)}</b> como <b>${esc(x.l.produto)}</b> (${esc(x.l.cod)}) em ${esc(x.i.e.pos || '—')}. ` +
        `No ERP, na mesma época, entrou o mesmo lote e a mesma quantidade de <b>${esc(y.l.produto)}</b> (${esc(y.l.cod)}).`,
      pistas:[tudo ? 'Trocando o código no mapa, as duas linhas fecham.' : 'O mapa tem mais desse lote do que o palete — confira a vaga antes de trocar.'],
      acoes:[...(tudo ? [{ rot:`Trocar o produto para ${nome}`, op:'campo', campo:'codigo', novo:normalizarCodigo(y.l.cod), primaria:true }] : []), { rot:'Pedir recontagem', op:'recontagem', primaria:!tudo }] };
    tirar.add(x.a); tirar.add(y.a); novos.push(n); _intel.cruz.set(x.l.k, n); _intel.cruz.set(y.l.k, n);
  }
  if (!tirar.size && !novos.length) return out;
  return [...out.filter(a => !tirar.has(a)), ...novos];
}
