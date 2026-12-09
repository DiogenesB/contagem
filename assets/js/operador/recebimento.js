/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · RECEBIMENTO (app do operador)

   O conferente:
     1. registra a chegada da nota (NF, filial, remetente,
        transportadora, placa, volumes, armazém)
     2. confere item a item depois que o XML entra no painel
        (ok ou problema; problema vai para o painel resolver)
     3. guarda cada lote numa vaga, depois que a nota deu entrada no
        ERP — vendo onde esse lote já está e as vagas livres do armazém

   Depende de: comum.js, comum/recebimento.js, mobile.html (OPERADOR).
   ═══════════════════════════════════════════════════════════════ */

const _ro = { recs:[], itens:new Map(), erpIdx:new Map(), aba:'conferir', carregado:0, erro:null, ocup:null, regras:null };
const roQuem = () => (typeof OPERADOR !== 'undefined' && OPERADOR) || (typeof QUEM !== 'undefined' && QUEM) || 'operador';
const roIso = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const roQ = n => Number(Math.round((Number(n) || 0) * 1000) / 1000).toLocaleString('pt-BR');
const roNum = v => { const s = String(v ?? '').trim(); if (!s) return null; const n = Number(s.replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const roFil = f => typeof seloFilial === 'function' && seloFilial(f) ? seloFilial(f) : `<span class="pill pill-pos">${esc(typeof filialCurta === 'function' ? filialCurta(f) : f || '')}</span>`;

/* ═══════════ CARGA ═══════════ */
async function carregarRecebimentoOp(forcar = true) {
  const el = $('ro-lista');
  if (!_ro.carregado) el.innerHTML = '<div class="empty"><div class="empty-icon">⏳</div><div class="empty-txt">Carregando…</div></div>';
  try {
    const recs = await buscarTudo(() => sb.from('recebimento_nf').select('*').eq('cancelado', false).gte('created_at', roIso(120)));
    const ids = recs.map(r => r.id);
    const itens = [];
    for (let i = 0; i < ids.length; i += 150)
      itens.push(...await buscarTudo(() => sb.from('recebimento_item').select('*').in('rec_id', ids.slice(i, i + 150))));
    const desde = recs.reduce((m, r) => { const d = String(r.emissao || r.created_at || '').slice(0, 10); return d && d < m ? d : m; }, roIso(30));
    const erp = await buscarTudo(() => sb.from('erp_mov').select('id, filial, nf, codigo, descricao, lote, quantidade, um, armazem, emissao, cli_cod, cli_nome')
      .eq('tipo_mov', 'Entrada').gte('emissao', desde));
    _ro.recs = recs;
    _ro.itens = new Map();
    for (const it of itens.sort((a, b) => (a.n_item || 0) - (b.n_item || 0) || a.id - b.id)) (_ro.itens.get(it.rec_id) || _ro.itens.set(it.rec_id, []).get(it.rec_id)).push(it);
    _ro.erpIdx = rcIndexarErp(erp);
    _ro.erro = null;
    _ro.carregado = Date.now();
  } catch (e) { _ro.erro = e; }
  renderRecebimentoOp();
}

function roLinhas() {
  return _ro.recs.map(r => {
    const itens = _ro.itens.get(r.id) || [];
    const erp = rcErpDaNota(r, _ro.erpIdx);
    return { r, itens, erp, st:rcStatus(r, itens, erp) };
  });
}

/* ═══════════ TELA ═══════════ */
function roAba(a) { _ro.aba = a; renderRecebimentoOp(); }
function renderRecebimentoOp() {
  const el = $('ro-lista');
  if (!el) return;
  if (_ro.erro) {
    const semTabela = /recebimento_|relation|schema cache|PGRST2/i.test(String(_ro.erro.message || _ro.erro.code || ''));
    el.innerHTML = `<div class="empty"><div class="empty-icon">⚠</div><div class="empty-txt">${semTabela ? 'O recebimento ainda não foi ligado no banco. Avise o gestor (sql/migracao-recebimento.sql).' : 'Não deu para carregar: ' + esc(_ro.erro.message || _ro.erro)}</div></div>`;
    return;
  }
  const ls = roLinhas();
  const hoje = roIso(0);
  const grupos = {
    conferir: ls.filter(x => x.st === 'conferir' || x.st === 'semxml'),
    guardar:  ls.filter(x => x.st === 'guardar'),
    esperando:ls.filter(x => x.st === 'esperando'),
    hoje:     ls.filter(x => String(x.r.chegou_em || '').slice(0, 10) === hoje || String(x.r.conferido_em || '').slice(0, 10) === hoje),
  };
  const rot = { conferir:'Conferir', guardar:'Guardar', esperando:'Esperando', hoje:'Hoje' };
  $('ro-abas').innerHTML = Object.keys(rot).map(k => `<button class="${_ro.aba === k ? 'active' : ''}" onclick="roAba('${k}')">${rot[k]}${grupos[k].length ? ` <span class="ro-n">${grupos[k].length}</span>` : ''}</button>`).join('');
  const lista = grupos[_ro.aba].sort((a, b) => String(b.r.chegou_em || b.r.created_at).localeCompare(String(a.r.chegou_em || a.r.created_at)));
  const vazio = { conferir:'Nada para conferir agora.', guardar:'Nada para guardar. A nota aparece aqui quando der entrada no ERP.', esperando:'Nenhuma nota esperada (XML importado antes de o caminhão chegar).', hoje:'Nenhuma nota hoje.' };
  if (!lista.length) { el.innerHTML = `<div class="empty"><div class="empty-icon">✓</div><div class="empty-txt">${vazio[_ro.aba]}</div></div>`; return; }
  if (_ro.aba === 'guardar') { el.innerHTML = lista.map(roCardGuardar).join(''); return; }
  el.innerHTML = lista.map(x => {
    const r = x.r;
    const st = RC_STATUS[x.st];
    let acao = '';
    if (x.st === 'esperando') acao = `<button class="btn btn-primary" onclick="roChegada(${r.id})">Chegou</button>`;
    else if (x.st === 'semxml') acao = `<div class="ro-espera">Esperando o XML no painel para conferir item a item.</div>`;
    else if (x.st === 'conferir') acao = `<button class="btn btn-primary" onclick="roConferir(${r.id})">Conferir ${x.itens.length} item(ns)</button>`;
    return `<article class="ro-item st-${st.cls}">
      <div class="li-top"><div class="li-body">
        <div class="li-nome">NF ${esc(r.nf)}${r.serie ? '/' + esc(r.serie) : ''} · ${esc(r.emitente || '—')}</div>
        <div class="li-meta">${esc(r.transportadora || 'transportadora não informada')}${r.placa ? ' · ' + esc(r.placa) : ''}${r.volumes ? ' · ' + roQ(r.volumes) + ' vol.' : ''}${r.armazem ? ' · arm. ' + esc(r.armazem) : ''}</div>
      </div><span class="pill ro-pill-${st.cls}">${esc(st.rot)}</span></div>
      <div class="ro-meta">${roFil(r.filial)} ${r.chegou_em ? `<span class="li-ts">chegou ${rcHora(r.chegou_em)}${r.chegou_por ? ' · ' + esc(r.chegou_por) : ''}</span>` : ''}</div>
      ${acao}</article>`;
  }).join('');
}

/* ═══════════ MODAL (um só, conteúdo trocado) ═══════════ */
function roModal(html) {
  let bg = $('modal-ro');
  if (!bg) {
    bg = document.createElement('div');
    bg.className = 'modal-bg'; bg.id = 'modal-ro';
    bg.addEventListener('click', e => { if (e.target === bg) roFecharModal(); });
    bg.innerHTML = '<div class="modal ro-modal"><div class="modal-handle"></div><div id="modal-ro-c"></div></div>';
    document.body.appendChild(bg);
  }
  $('modal-ro-c').innerHTML = html;
  bg.classList.add('open');
  bg.querySelector('.modal').scrollTop = 0;
}
function roFecharModal() { $('modal-ro')?.classList.remove('open'); }

/* ═══════════ 1. CHEGADA ═══════════ */
function roChegada(id = null) {
  const r = id ? _ro.recs.find(x => x.id === id) : null;
  const sugere = campo => [...new Set(_ro.recs.map(x => x[campo]).filter(Boolean))].sort().slice(0, 60).map(v => `<option value="${esc(v)}">`).join('');
  const filiais = (typeof FILIAIS !== 'undefined' ? FILIAIS : []).map(f => `<option value="${f.codigos[0]}" ${r?.filial === f.codigos[0] ? 'selected' : ''}>${esc(f.nome)}</option>`).join('');
  roModal(`
    <div class="modal-title">${r ? `Chegou a NF ${esc(r.nf)}` : 'Chegou uma nota'}</div>
    <div class="modal-sub">${r ? 'Os dados vieram do XML: confira e complete.' : 'Só notas de PA e ME. Data e hora entram sozinhas.'}</div>
    <input type="hidden" id="ro-c-id" value="${r ? r.id : ''}">
    <div class="ro-grid2">
      <div class="field"><label for="ro-c-nf">Número da NF *</label><input type="text" id="ro-c-nf" inputmode="numeric" value="${esc(r?.nf || '')}" ${r ? 'readonly' : ''} autocomplete="off"></div>
      <div class="field"><label for="ro-c-serie">Série <span class="opt">(opcional)</span></label><input type="text" id="ro-c-serie" inputmode="numeric" value="${esc(r?.serie || '')}" ${r ? 'readonly' : ''}></div>
    </div>
    <div class="field"><label for="ro-c-fil">Filial que recebe *</label><select id="ro-c-fil" ${r ? 'disabled' : ''}><option value="">Escolha…</option>${filiais}</select></div>
    <div class="field"><label for="ro-c-emit">Remetente (quem mandou) *</label><input type="text" id="ro-c-emit" list="ro-dl-emit" value="${esc(r?.emitente || '')}" autocomplete="off"><datalist id="ro-dl-emit">${sugere('emitente')}</datalist></div>
    <div class="field"><label for="ro-c-transp">Transportadora</label><input type="text" id="ro-c-transp" list="ro-dl-transp" value="${esc(r?.transportadora || '')}" autocomplete="off"><datalist id="ro-dl-transp">${sugere('transportadora')}</datalist></div>
    <div class="ro-grid2">
      <div class="field"><label for="ro-c-placa">Placa</label><input type="text" id="ro-c-placa" class="inp-up" value="${esc(r?.placa || '')}" autocomplete="off"></div>
      <div class="field"><label for="ro-c-vol">Volumes</label><input type="text" id="ro-c-vol" inputmode="decimal" value="${r?.volumes ?? ''}"></div>
    </div>
    <div class="field"><label for="ro-c-mot">Motorista <span class="opt">(opcional)</span></label><input type="text" id="ro-c-mot" value="${esc(r?.motorista || '')}" autocomplete="off"></div>
    <div class="field"><label for="ro-c-arm">Armazém de destino</label><select id="ro-c-arm"><option value="">—</option>${RC_ARMAZENS.map(a => `<option ${r?.armazem === a ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
    <div class="field"><label for="ro-c-obs">Observação <span class="opt">(opcional)</span></label><input type="text" id="ro-c-obs" value="${esc(r?.obs || '')}" placeholder="ex.: lona rasgada, palete tombado"></div>
    <div class="modal-foot"><button class="btn btn-ghost narrow" onclick="roFecharModal()">Cancelar</button><button class="btn btn-primary" id="ro-c-ok" onclick="roSalvarChegada()">Registrar chegada</button></div>`);
  if (!r) setTimeout(() => $('ro-c-nf')?.focus(), 80);
}
async function roSalvarChegada() {
  const id = Number($('ro-c-id').value) || null;
  const nf = rcNf($('ro-c-nf').value);
  const filial = $('ro-c-fil').value;
  const emit = $('ro-c-emit').value.trim();
  const vol = roNum($('ro-c-vol').value);
  if (!nf) { toast('Digite o número da NF.', 'err'); $('ro-c-nf').focus(); return; }
  if (!filial) { toast('Escolha a filial que recebe.', 'err'); return; }
  if (!emit) { toast('Informe o remetente.', 'err'); $('ro-c-emit').focus(); return; }
  if (Number.isNaN(vol)) { toast('Volumes: só número.', 'err'); return; }
  const agora = new Date().toISOString();
  const dados = { emitente:emit, transportadora:$('ro-c-transp').value.trim() || null, placa:$('ro-c-placa').value.trim().toUpperCase() || null,
    motorista:$('ro-c-mot').value.trim() || null, volumes:vol, armazem:$('ro-c-arm').value || null, obs:$('ro-c-obs').value.trim() || null,
    chegou_em:agora, chegou_por:roQuem(), updated_at:agora };
  $('ro-c-ok').disabled = true;
  try {
    let alvo = id;
    if (!alvo) {
      // A mesma NF já existe? Esperando chegar (XML antes): liga nela. Já chegou: avisa.
      const { data, error } = await sb.from('recebimento_nf').select('id, chegou_em, chegou_por, emitente').eq('filial', filial).eq('nf', nf).eq('cancelado', false);
      if (error) throw error;
      const ja = (data || []).find(d => d.chegou_em);
      if (ja && !confirm(`A NF ${nf} já teve a chegada registrada em ${rcHora(ja.chegou_em)}${ja.chegou_por ? ' por ' + ja.chegou_por : ''} (${ja.emitente || ''}).\n\nÉ outra nota com o mesmo número (outro remetente)?`)) { $('ro-c-ok').disabled = false; return; }
      alvo = (data || []).find(d => !d.chegou_em)?.id || null;
    }
    if (alvo) {
      const { error } = await sb.from('recebimento_nf').update(dados).eq('id', alvo);
      if (error) throw error;
    } else {
      const { error } = await sb.from('recebimento_nf').insert({ ...dados, filial, nf, serie:$('ro-c-serie').value.trim() || null });
      if (error) throw error;
    }
    toast(`Chegada da NF ${nf} registrada.`, 'ok');
    roFecharModal();
    _ro.aba = 'conferir';
    carregarRecebimentoOp();
  } catch (e) {
    toast('Não deu para salvar: ' + (e.message || e), 'err', 6000);
    $('ro-c-ok').disabled = false;
  }
}

/* ═══════════ 2. CONFERÊNCIA ═══════════ */
const _roConf = new Map();   // item id → { conf, tipo, qtd, obs }
function roConferir(id) {
  const x = roLinhas().find(l => l.r.id === id);
  if (!x) return;
  _roConf.clear();
  for (const i of x.itens) _roConf.set(i.id, { conf:i.conf || null, tipo:i.conf_tipo || '', qtd:i.conf_qtd ?? '', obs:i.conf_obs || '' });
  roModal(`
    <div class="modal-title">Conferir NF ${esc(x.r.nf)}</div>
    <div class="modal-sub">${esc(x.r.emitente || '')} · olhe a nota e o físico e marque cada item.</div>
    <div id="ro-conf-itens">${x.itens.map(roItemConfHtml).join('')}</div>
    <div class="field" style="margin-top:12px"><label for="ro-conf-obs">Observação da conferência <span class="opt">(opcional)</span></label><input type="text" id="ro-conf-obs" value="${esc(x.r.conf_obs || '')}"></div>
    <div class="modal-foot"><button class="btn btn-ghost narrow" onclick="roFecharModal()">Depois</button><button class="btn btn-primary" id="ro-conf-ok" onclick="roSalvarConferencia(${id})">Finalizar conferência</button></div>`);
  roConfAtualizar();
}
function roItemConfHtml(i) {
  const c = _roConf.get(i.id) || {};
  return `<div class="ro-ci ${c.conf ? 'ci-' + c.conf : ''}" id="ro-ci-${i.id}">
    <div class="li-nome">${esc(i.descricao || i.codigo)}</div>
    <div class="li-meta">${esc(i.codigo || '')}${i.lote ? ` · lote <b>${esc(i.lote)}</b>` : ' · sem lote no XML'}${i.dt_fabricacao ? ` · fab. ${rcDia(i.dt_fabricacao)}` : ''}${i.dt_validade ? ` · val. ${rcDia(i.dt_validade)}` : ''}</div>
    <div class="ro-ci-q">Na nota: <b>${roQ(i.quantidade)} ${esc(i.un || '')}</b></div>
    <div class="ro-ci-bt">
      <button class="btn btn-sm ${c.conf === 'ok' ? 'btn-primary' : ''}" onclick="roMarcar(${i.id},'ok')">✓ Ok</button>
      <button class="btn btn-sm ${c.conf === 'problema' ? 'btn-danger' : ''}" onclick="roMarcar(${i.id},'problema')">! Problema</button>
    </div>
    <div class="ro-ci-prob" ${c.conf === 'problema' ? '' : 'hidden'}>
      <div class="field"><label>Qual problema</label><select onchange="_roConf.get(${i.id}).tipo=this.value;roConfAtualizar()"><option value="">Escolha…</option>${RC_TIPOS_PROBLEMA.map(t => `<option ${c.tipo === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <div class="ro-grid2">
        <div class="field"><label>Quanto chegou</label><input type="text" inputmode="decimal" value="${c.qtd ?? ''}" oninput="_roConf.get(${i.id}).qtd=this.value"></div>
        <div class="field"><label>Detalhe</label><input type="text" value="${esc(c.obs || '')}" placeholder="lote que veio, avaria…" oninput="_roConf.get(${i.id}).obs=this.value"></div>
      </div>
    </div></div>`;
}
function roMarcar(id, v) {
  const c = _roConf.get(id);
  c.conf = v;
  const el = $('ro-ci-' + id);
  el.className = `ro-ci ci-${v}`;
  el.querySelectorAll('.ro-ci-bt .btn').forEach((b, k) => { b.classList.toggle('btn-primary', v === 'ok' && k === 0); b.classList.toggle('btn-danger', v === 'problema' && k === 1); });
  el.querySelector('.ro-ci-prob').hidden = v !== 'problema';
  roConfAtualizar();
}
function roConfAtualizar() {
  const vals = [..._roConf.values()];
  const falta = vals.filter(c => !c.conf || (c.conf === 'problema' && !c.tipo)).length;
  const bt = $('ro-conf-ok');
  if (!bt) return;
  bt.disabled = !!falta || !vals.length;
  bt.textContent = falta ? `Falta marcar ${falta} item(ns)` : vals.some(c => c.conf === 'problema') ? 'Finalizar com problema' : 'Finalizar: tudo ok';
}
async function roSalvarConferencia(id) {
  const agora = new Date().toISOString(), quem = roQuem();
  const vals = [..._roConf.entries()];
  for (const [, c] of vals) if (c.conf === 'problema' && Number.isNaN(roNum(c.qtd))) { toast('"Quanto chegou": só número.', 'err'); return; }
  $('ro-conf-ok').disabled = true;
  try {
    for (const [itemId, c] of vals) {
      const { error } = await sb.from('recebimento_item').update({ conf:c.conf, conf_tipo:c.conf === 'problema' ? c.tipo : null,
        conf_qtd:c.conf === 'problema' ? roNum(c.qtd) : null, conf_obs:c.conf === 'problema' ? (c.obs || '').trim() || null : null,
        conferido_por:quem, conferido_em:agora }).eq('id', itemId);
      if (error) throw error;
    }
    const prob = vals.some(([, c]) => c.conf === 'problema');
    const { error } = await sb.from('recebimento_nf').update({ conferencia:prob ? 'problema' : 'ok', conferido_em:agora, conferido_por:quem,
      conf_obs:$('ro-conf-obs').value.trim() || null, resolvido_em:null, resolvido_por:null, resolucao:null, updated_at:agora }).eq('id', id);
    if (error) throw error;
    toast(prob ? 'Conferência com problema: foi para o painel resolver.' : 'Conferência ok.', prob ? 'warn' : 'ok', 5000);
    roFecharModal();
    carregarRecebimentoOp();
  } catch (e) {
    toast('Não deu para salvar: ' + (e.message || e), 'err', 6000);
    $('ro-conf-ok').disabled = false;
  }
}

/* ═══════════ 3. GUARDAR ═══════════ */
// Cada item a guardar com o código e o armazém do ERP (pelo lote).
function roItensGuardar(x) {
  const cmp = rcComparar(x.itens, x.erp);
  return x.itens.map(i => {
    const c = cmp.find(k => i.lote ? String(k.lote || '').toUpperCase() === String(i.lote).toUpperCase() : k.codigo === normalizarCodigo(i.codigo));
    const codigo = c?.codigo || normalizarCodigo(i.codigo);
    return { i, codigo, nome:(typeof produtoPorCodigo === 'function' && produtoPorCodigo(codigo)?.nome) || i.descricao || codigo,
      armazem:c?.arms?.[0] || x.r.armazem || '', falta:Math.max(0, (Number(i.quantidade) || 0) - (Number(i.guardado) || 0)) };
  });
}
function roCardGuardar(x) {
  const its = roItensGuardar(x);
  return `<article class="ro-item st-info">
    <div class="li-top"><div class="li-body"><div class="li-nome">NF ${esc(x.r.nf)} · ${esc(x.r.emitente || '')}</div>
      <div class="li-meta">deu entrada no ERP · ${roFil(x.r.filial)}</div></div></div>
    ${its.map(g => `<div class="ro-gi ${g.falta > 0.001 ? '' : 'feito'}">
      <div class="li-body"><div class="ro-gi-n">${esc(g.nome)}</div>
        <div class="li-meta">${esc(g.codigo)} · lote <b>${esc(g.i.lote || '—')}</b> · arm. <b>${esc(g.armazem || '—')}</b>${g.i.dt_validade ? ' · val. ' + rcDia(g.i.dt_validade) : ''}</div>
        <div class="li-meta">${g.falta > 0.001 ? `falta guardar <b>${roQ(g.falta)} ${esc(g.i.un || '')}</b>` : 'guardado'}${(g.i.guardas || []).length ? ' · ' + g.i.guardas.map(v => `<span class="pill pill-pos">${esc(v.pos)}</span>`).join(' ') : ''}</div></div>
      ${g.falta > 0.001 ? `<button class="btn btn-primary btn-sm" onclick="roGuardar(${x.r.id},${g.i.id})">Guardar</button>` : ''}</div>`).join('')}
  </article>`;
}
async function roGuardar(recId, itemId) {
  const x = roLinhas().find(l => l.r.id === recId);
  const g = x && roItensGuardar(x).find(k => k.i.id === itemId);
  if (!g) return;
  roModal('<div class="modal-title">Procurando vagas…</div><div class="empty"><div class="empty-icon">⏳</div></div>');
  try {
    const [ocup, regras] = await Promise.all([rcOcupacao(), rcRegrasLinhas()]);
    _ro.ocup = ocup; _ro.regras = regras; _ro.guardando = { recId, itemId, g };
    const s = rcSugerir({ codigo:g.codigo, lote:g.i.lote, armazem:g.armazem }, ocup, regras);
    const tipoTxt = { lote:'já tem esse lote', vazia:'linha vazia', outra:'tem outros produtos' };
    roModal(`
      <div class="modal-title">Guardar ${esc(g.nome)}</div>
      <div class="modal-sub">lote <b>${esc(g.i.lote || '—')}</b> · armazém <b>${esc(g.armazem || '—')}</b> · falta ${roQ(g.falta)} ${esc(g.i.un || '')}</div>
      <div class="ro-sec">Esse lote já está em</div>
      ${s.mesmo.length ? `<div class="ro-chips">${s.mesmo.map(m => `<span class="pill pill-pos">${esc(m.pos)} · ${roQ(m.qtd)}${m.arm && g.armazem && m.arm !== normalizarArmazem(g.armazem) ? ' · arm. ' + esc(m.arm) : ''}</span>`).join(' ')}</div>` : '<div class="li-meta">Esse lote ainda não está no drive.</div>'}
      <div class="ro-sec">Vagas livres ${g.armazem ? `nas linhas do ${esc(g.armazem)}` : ''}</div>
      ${s.linhas.slice(0, 5).map(l => `<div class="ro-lin"><div><b class="mono">${esc(l.linha)}</b> <span class="li-meta">${tipoTxt[l.tipo]} · ${l.livres.length} livre(s)</span></div>
        <div class="ro-chips">${l.livres.slice(0, 6).map(p => `<button class="pill pill-pos ro-vaga" onclick="$('ro-g-pos').value='${p}';document.querySelectorAll('.ro-vaga').forEach(b=>b.classList.toggle('sel',b.textContent==='${p}'))">${p}</button>`).join('')}</div></div>`).join('')
        || `<div class="li-meta">Nenhuma vaga livre nas linhas ${g.armazem ? 'do ' + esc(g.armazem) : 'com regra'}. Digite a vaga.</div>`}
      <div class="ro-grid2" style="margin-top:12px">
        <div class="field"><label for="ro-g-pos">Vaga *</label><input type="text" id="ro-g-pos" class="inp-up" placeholder="B1-05-1-1" autocomplete="off"></div>
        <div class="field"><label for="ro-g-qtd">Quantidade *</label><input type="text" id="ro-g-qtd" inputmode="decimal" value="${roQ(g.falta).replace(/\./g, '')}"></div>
      </div>
      <div class="li-meta">Dá para guardar em várias vagas: guarde uma, o resto continua na lista.</div>
      <div class="modal-foot"><button class="btn btn-ghost narrow" onclick="roFecharModal()">Cancelar</button><button class="btn btn-primary" id="ro-g-ok" onclick="roSalvarGuarda()">Guardar aqui</button></div>`);
  } catch (e) {
    roModal(`<div class="modal-title">Não deu para ver as vagas</div><div class="modal-sub">${esc(e.message || e)}</div><div class="modal-foot"><button class="btn btn-ghost" onclick="roFecharModal()">Fechar</button></div>`);
  }
}
async function roSalvarGuarda() {
  const { recId, itemId, g } = _ro.guardando || {};
  if (!g) return;
  const pos = $('ro-g-pos').value.trim().toUpperCase();
  const qtd = roNum($('ro-g-qtd').value);
  if (!TODAS_POSICOES.includes(pos)) { toast(`A vaga ${pos || '(vazia)'} não existe no mapa.`, 'err'); $('ro-g-pos').focus(); return; }
  if (!qtd || Number.isNaN(qtd) || qtd <= 0) { toast('Quantidade inválida.', 'err'); return; }
  if (qtd > g.falta + 0.001 && !confirm(`${roQ(qtd)} é mais do que falta guardar (${roQ(g.falta)}). Guardar assim mesmo?`)) return;
  const ali = (_ro.ocup || []).filter(o => o.posicao === pos);
  if (ali.length && !confirm(`A vaga ${pos} já tem ${ali.map(o => `${o.produto_nome || o.codigo} (lote ${o.lote || '—'})`).join(', ')}.\n\nGuardar junto?`)) return;
  $('ro-g-ok').disabled = true;
  const quem = roQuem(), agora = new Date().toISOString();
  try {
    if (typeof QUEM !== 'undefined' && !QUEM) QUEM = quem;
    const filial = (typeof codigoFilialDoProduto === 'function' && codigoFilialDoProduto(g.codigo)) || (_ro.recs.find(r => r.id === recId)?.filial) || null;
    await inserirResiliente('historico', {
      codigo:g.codigo, produto_nome:g.nome, lote:g.i.lote || '', armazem:normalizarArmazem(g.armazem), quantidade:qtd, filial,
      posicao:pos, ocupacao_ativa:true, confirmado:true, origem:'recebimento', tipo:'ocupacao', usuario:quem, feito_por:quem, created_at:agora,
    });
    const nf = _ro.recs.find(r => r.id === recId)?.nf;
    await registrarAlteracao({ acao:'ocupou', posicao:pos, codigo:g.codigo, produto_nome:g.nome, lote:g.i.lote, armazem:g.armazem,
      qtd_antes:0, qtd_depois:qtd, tabela_ref:'historico', obs:`recebimento NF ${nf || ''}`.trim() });
    // Soma no item (lê de novo para não perder guarda feita em outro celular).
    const { data:atual, error:eL } = await sb.from('recebimento_item').select('guardado, guardas').eq('id', itemId).single();
    if (eL) throw eL;
    const guardas = [...(atual?.guardas || []), { pos, qtd, por:quem, em:agora, codigo:g.codigo, armazem:g.armazem }];
    const { error } = await sb.from('recebimento_item').update({ guardado:(Number(atual?.guardado) || 0) + qtd, guardas }).eq('id', itemId);
    if (error) throw error;
    toast(`${g.nome} guardado em ${pos}.`, 'ok');
    roFecharModal();
    carregarRecebimentoOp();
  } catch (e) {
    toast('Não deu para guardar: ' + (e.message || e), 'err', 6000);
    $('ro-g-ok').disabled = false;
  }
}
