/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · RECEBIMENTO (painel)

   Todas as notas que chegaram: o que falta (XML, conferência, entrada
   no ERP, guardar), os problemas da conferência para o gestor ou o
   assistente resolver, e as notas que entraram no ERP sem ninguém
   registrar a chegada. O XML da NF-e é importado aqui.

   Depende de: comum.js, comum/recebimento.js, saldo-erp.js (saData).
   ═══════════════════════════════════════════════════════════════ */

const _rc = { recs:null, itens:new Map(), erpIdx:new Map(), erpRows:[], erro:null, periodo:'30', filtro:'', q:'', carregado:0, carregando:null, aberto:null, rel:null };
const RC_PERIODOS = [['7', '7 dias'], ['30', '30 dias'], ['90', '90 dias']];
const rcQuem = () => (typeof USUARIO !== 'undefined' && USUARIO?.nome) || (typeof QUEM !== 'undefined' && QUEM) || 'painel';
const rcIsoDias = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const rcTag = (st) => `<span class="tag t-${RC_STATUS[st].cls}">${esc(RC_STATUS[st].rot)}</span>`;
const rcQ = n => num(Math.round((Number(n) || 0) * 1000) / 1000);

/* ═══════════ CARGA ═══════════ */
async function carregarRecebimento(forcar = false) {
  if (_rc.carregando) return _rc.carregando;
  if (!forcar && _rc.recs && Date.now() - _rc.carregado < 60e3) { renderRecebimento(); return; }
  if (!_rc.recs) $('rc-corpo').innerHTML = '<div class="skeleton">carregando o recebimento…</div>';
  _rc.carregando = (async () => {
    try {
      // 180 dias de notas (o período filtra na tela; nota aberta aparece sempre).
      const recs = await buscarTudo(() => sb.from('recebimento_nf').select('*').gte('created_at', rcIsoDias(180)));
      const ids = recs.map(r => r.id);
      const itens = [];
      for (let i = 0; i < ids.length; i += 150)
        itens.push(...await buscarTudo(() => sb.from('recebimento_item').select('*').in('rec_id', ids.slice(i, i + 150))));
      const desde = recs.reduce((m, r) => { const d = String(r.emissao || r.created_at || '').slice(0, 10); return d && d < m ? d : m; }, rcIsoDias(Math.max(90, Number(_rc.periodo))));
      const erp = await buscarTudo(() => sb.from('erp_mov')
        .select('id, filial, nf, serie, codigo, descricao, lote, quantidade, um, armazem, emissao, cli_cod, cli_nome, cli_uf, usuario, usuario_import, tipo_prod, tes_desc, dt_validade')
        .eq('tipo_mov', 'Entrada').gte('emissao', desde));
      _rc.recs = recs;
      _rc.itens = new Map();
      for (const it of itens.sort((a, b) => (a.n_item || 0) - (b.n_item || 0) || a.id - b.id)) (_rc.itens.get(it.rec_id) || _rc.itens.set(it.rec_id, []).get(it.rec_id)).push(it);
      _rc.erpRows = erp.filter(r => typeof resolverFilial !== 'function' || resolverFilial(r.filial));
      _rc.erpIdx = rcIndexarErp(_rc.erpRows);
      _rc.erro = null;
      _rc.carregado = Date.now();
    } catch (e) { _rc.erro = e; }
  })();
  try { await _rc.carregando; } finally { _rc.carregando = null; }
  renderRecebimento();
  if (_rc.aberto) rcAbrir(_rc.aberto);
}

/* Cada nota com os itens, a entrada do ERP e o status. */
function rcLinhas() {
  return (_rc.recs || []).map(r => {
    const itens = _rc.itens.get(r.id) || [];
    const erp = rcErpDaNota(r, _rc.erpIdx);
    const st = rcStatus(r, itens, erp);
    const tot = itens.reduce((s, i) => s + (Number(i.quantidade) || 0), 0);
    const guard = itens.reduce((s, i) => s + (Number(i.guardado) || 0), 0);
    const cmp = erp.length ? rcComparar(itens, erp) : [];
    return { r, itens, erp, st, tot, guard, cmp, diverge:cmp.some(c => c.sit !== 'ok'), parada:rcParada(r, erp),
      quando:r.chegou_em || r.xml_em || r.created_at };
  });
}
// Entrou no ERP (PA/ME) e ninguém registrou a chegada.
function rcSemChegada(linhas, desde) {
  const tem = new Set(linhas.map(x => `${String(x.r.filial || '').trim()}|${rcNf(x.r.nf)}`));
  const g = new Map();
  for (const r of _rc.erpRows) {
    if (!['PA', 'ME'].includes(String(r.tipo_prod || '').trim().toUpperCase())) continue;
    if (String(r.emissao).slice(0, 10) < desde) continue;
    const k = `${String(r.filial || '').trim()}|${rcNf(r.nf)}`;
    if (tem.has(k)) continue;
    (g.get(k) || g.set(k, []).get(k)).push(r);
  }
  return [...g.values()].map(rs => ({ r:rs[0], rs })).sort((a, b) => String(b.r.emissao).localeCompare(String(a.r.emissao)));
}

/* Contador do menu: o que espera o gestor ou o assistente (problema
   sem resolver e nota que chegou sem XML). */
function rcBadge(n) {
  const el = $('nc-recebimento');
  if (!el) return;
  el.textContent = n; el.className = 'nav-count' + (n ? ' alerta' : '');
}
async function rcContar() {
  try {
    const { data, error } = await sb.from('recebimento_nf').select('conferencia, resolvido_em, chegou_em, xml_em, cancelado').eq('cancelado', false).gte('created_at', rcIsoDias(180));
    if (error) throw error;
    rcBadge((data || []).filter(r => (r.conferencia === 'problema' && !r.resolvido_em) || (r.chegou_em && !r.xml_em)).length);
  } catch { rcBadge(0); }
}

/* ═══════════ TELA ═══════════ */
function rcSet(campo, v) { _rc[campo] = _rc[campo] === v && campo === 'filtro' ? '' : v; renderRecebimento(); }

function renderRecebimento() {
  const corpo = $('rc-corpo');
  if (!corpo) return;
  $('rc-ctrl').innerHTML = `<div class="seg">${RC_PERIODOS.map(([v, t]) => `<button class="${_rc.periodo === v ? 'active' : ''}" onclick="rcSet('periodo','${v}')">${t}</button>`).join('')}</div>
    <input type="search" class="mv-busca" id="rc-busca" placeholder="NF, remetente, transportadora, placa, produto ou lote" value="${esc(_rc.q)}"
      oninput="_rc.q=this.value;clearTimeout(_rc.t);_rc.t=setTimeout(()=>{renderRecebimento();const e=$('rc-busca');if(e){e.focus();e.setSelectionRange(e.value.length,e.value.length);}},300)">`;
  if (_rc.erro) {
    const semTabela = /recebimento_|relation|schema cache|PGRST2/i.test(String(_rc.erro.message || _rc.erro.code || ''));
    corpo.innerHTML = `<div class="aviso a-warn"><span class="aviso-ico">!</span><div><b>${semTabela ? 'O recebimento ainda não está no banco' : 'Não deu para carregar'}</b>
      ${semTabela ? 'Rode o <code>sql/migracao-recebimento.sql</code> no SQL Editor do Supabase (uma vez).' : esc(_rc.erro.message || _rc.erro)}</div></div>`;
    $('rc-kpis').innerHTML = '';
    return;
  }
  if (!_rc.recs) return;
  const desde = rcIsoDias(Number(_rc.periodo) - 1);
  const todas = rcLinhas();
  // No período ou ainda em aberto (aberta não some por ser antiga).
  const vis = todas.filter(x => String(x.quando).slice(0, 10) >= desde || !['guardada', 'cancelada'].includes(x.st));
  const semCheg = rcSemChegada(todas, desde);
  const n = st => vis.filter(x => x.st === st).length;
  rcBadge(todas.filter(x => x.st === 'problema' || x.st === 'semxml').length);
  const paradas = vis.filter(x => x.parada).length;
  const cart = (id, rot, v, sub, cls = '') => `<button class="mv-cart rc-cart ${cls}${_rc.filtro === id ? ' on' : ''}" onclick="rcSet('filtro','${id}')">
    <span class="mv-cart-t">${rot}</span><b>${num(v)}</b><small>${sub}</small></button>`;
  $('rc-kpis').innerHTML = `<div class="mv-carts">
    ${cart('problema', 'Com problema', n('problema'), 'gestor ou assistente resolve', n('problema') ? 'rc-neg' : '')}
    ${cart('semxml', 'Falta o XML', n('semxml'), 'importar no painel', n('semxml') ? 'rc-warn' : '')}
    ${cart('conferir', 'Falta conferir', n('conferir'), 'conferente no celular')}
    ${cart('erp', 'Aguardando entrada no ERP', n('erp'), paradas ? `<span class="num-neg">${num(paradas)} parada(s) há +${RC_HORAS_PARADA} h</span>` : 'o robô marca sozinho', paradas ? 'rc-neg' : '')}
    ${cart('guardar', 'Para guardar', n('guardar'), 'deu entrada, falta o drive')}
    ${cart('esperando', 'Esperando chegar', n('esperando'), 'XML importado antes')}
    ${cart('semcheg', 'Entrou no ERP sem chegada', semCheg.length, 'ninguém registrou', semCheg.length ? 'rc-warn' : '')}
  </div>`;

  if (_rc.filtro === 'semcheg') { corpo.innerHTML = rcHtmlSemChegada(semCheg) + rcRelatorioHtml(); return; }
  const q = _rc.q.trim().toUpperCase();
  const f = vis.filter(x => (!_rc.filtro || x.st === _rc.filtro) && (!q || [x.r.nf, x.r.emitente, x.r.transportadora, x.r.placa, x.r.motorista, x.r.pedido_ref,
    ...x.itens.flatMap(i => [i.descricao, i.codigo, i.lote])].some(v => String(v || '').toUpperCase().includes(q))))
    .sort((a, b) => (_rc.filtro ? 0 : RC_STATUS[a.st].ordem - RC_STATUS[b.st].ordem) || String(b.quando).localeCompare(String(a.quando)));
  _rc.export = () => f.map(x => ({ Chegada:x.r.chegou_em ? rcHora(x.r.chegou_em) : '', NF:x.r.nf, Serie:x.r.serie, Filial:x.r.filial, Remetente:x.r.emitente,
    Transportadora:x.r.transportadora, Placa:x.r.placa, Motorista:x.r.motorista, Volumes:x.r.volumes, Itens:x.itens.length, Conferencia:x.r.conferencia || '',
    'Conferido por':x.r.conferido_por || '', 'Entrada no ERP':x.erp.length ? 'sim' : 'não', 'Armazém ERP':[...new Set(x.erp.map(e => normalizarArmazem(e.armazem)))].join(' '),
    'Lançado por':[...new Set(x.erp.map(e => e.usuario).filter(Boolean))].join(', '), Guardado:x.tot ? `${rcQ(x.guard)} de ${rcQ(x.tot)}` : '', Situacao:RC_STATUS[x.st].rot }));
  const p = fatiar('rc-lista', f, _rc.filtro + q + _rc.periodo + f.length);
  corpo.innerHTML = rcRelatorioHtml() + `<div class="panel"><div class="panel-head"><div><div class="section-title">${_rc.filtro ? esc(RC_STATUS[_rc.filtro].rot) : 'Notas'}</div>
      <div class="section-note">${num(f.length)} nota(s)${_rc.filtro ? ` · <a href="#" onclick="rcSet('filtro','${_rc.filtro}');return false">ver todas</a>` : ' · as abertas primeiro'}</div></div></div>
    <div class="tbl-wrap"><table class="tbl rc-tbl"><thead><tr><th>Chegada</th><th>NF</th><th>Remetente</th><th>Transportadora</th><th class="num">Vol.</th><th>Conferência</th><th>Entrada no ERP</th><th class="num">Guardado</th><th>Situação</th></tr></thead>
    <tbody>${p.itens.map(x => `<tr class="rc-lin" onclick="rcAbrir(${x.r.id})">
      <td class="mono">${x.r.chegou_em ? rcHora(x.r.chegou_em) : '<span class="num-zero">não chegou</span>'}<div class="sub">${esc(x.r.chegou_por || '')}</div></td>
      <td class="mono"><b>${esc(x.r.nf)}</b>${x.r.serie ? `<span class="sub"> / ${esc(x.r.serie)}</span>` : ''}<div class="sub">${typeof badgeFilial === 'function' ? badgeFilial(x.r.filial) : esc(x.r.filial || '')}</div></td>
      <td><div class="mv-corta" title="${esc(x.r.emitente || '')}">${esc(x.r.emitente || '—')}</div>${x.r.pedido_ref ? `<div class="sub">pedido ${esc(x.r.pedido_ref)}</div>` : ''}</td>
      <td><div class="mv-corta">${esc(x.r.transportadora || '—')}</div><div class="sub mono">${esc(x.r.placa || '')}</div></td>
      <td class="num">${x.r.volumes ? num(x.r.volumes) : '—'}</td>
      <td>${x.r.conferencia === 'ok' ? '<span class="tag t-ok">Ok</span>' : x.r.conferencia === 'problema' ? `<span class="tag t-neg">Problema</span>${x.r.resolvido_em ? '<div class="sub">resolvido</div>' : ''}` : '<span class="num-zero">—</span>'}${x.r.conferido_por ? `<div class="sub">${esc(x.r.conferido_por)}</div>` : ''}</td>
      <td>${x.erp.length ? `<span class="tag ${x.diverge ? 't-warn' : 't-ok'}">${x.diverge ? 'Entrou, com diferença' : 'Deu entrada'}</span><div class="sub">${esc([...new Set(x.erp.map(e => normalizarArmazem(e.armazem)))].join(' · '))}${x.r.armazem && !x.erp.some(e => normalizarArmazem(e.armazem) === normalizarArmazem(x.r.armazem)) ? ` <span class="num-neg">(indicado ${esc(x.r.armazem)})</span>` : ''}</div>`
        : x.st === 'cancelada' ? '—' : `<span class="${x.parada ? 'num-neg' : 'num-zero'}">${x.parada ? `parada há ${num(Math.floor((Date.now() - new Date(x.r.chegou_em)) / 3600e3))} h` : 'ainda não'}</span>`}</td>
      <td class="num">${x.tot ? `${rcQ(x.guard)} <small class="sa-un">de ${rcQ(x.tot)}</small>` : '—'}</td>
      <td>${rcTag(x.st)}</td></tr>`).join('') || `<tr><td colspan="9" class="num-zero">${_rc.recs.length ? 'Nada com esses filtros.' : 'Nenhuma nota ainda. O conferente registra a chegada no celular (Recebimento) ou você importa o XML aqui.'}</td></tr>`}</tbody></table></div>
    ${barraPag('rc-lista', p, 'nota(s)')}</div>`;
}

function rcHtmlSemChegada(ls) {
  _rc.export = () => ls.map(x => ({ Emissao:String(x.r.emissao).slice(0, 10), NF:x.r.nf, Filial:x.r.filial, Remetente:x.r.cli_nome, Itens:x.rs.length,
    Lotes:[...new Set(x.rs.map(r => r.lote).filter(Boolean))].join(' '), Armazem:[...new Set(x.rs.map(r => normalizarArmazem(r.armazem)))].join(' '), 'Lançado por':x.r.usuario || '' }));
  return `<div class="panel"><div class="panel-head"><div><div class="section-title">Entrou no ERP sem registro de chegada</div>
    <div class="section-note">notas de entrada de PA e ME no período que ninguém registrou no celular · <a href="#" onclick="rcSet('filtro','semcheg');return false">voltar</a></div></div></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>NF</th><th>Remetente</th><th>Itens</th><th>Armazém</th><th>Lançado por</th></tr></thead>
    <tbody>${ls.map(x => `<tr><td class="mono"><b>${esc(rcNf(x.r.nf))}</b><div class="sub">NF de ${rcDia(x.r.emissao)} · ${esc(filialCurta(x.r.filial))}</div></td>
      <td>${esc(x.r.cli_nome || '—')}${x.r.cli_uf ? ` <span class="sub">${esc(x.r.cli_uf)}</span>` : ''}<div class="sub">${esc(x.r.tes_desc || '')}</div></td>
      <td>${x.rs.map(r => `<div>${esc(r.descricao || r.codigo)} <span class="sub mono">${esc(r.lote || '')} · ${rcQ(r.quantidade)} ${esc(rcUn(r.um))}</span></div>`).join('')}</td>
      <td class="mono">${esc([...new Set(x.rs.map(r => normalizarArmazem(r.armazem)))].join(' · '))}</td><td>${esc(x.r.usuario || x.r.usuario_import || '—')}</td></tr>`).join('')
      || '<tr><td colspan="5" class="num-zero">Nenhuma: toda nota de entrada do período tem a chegada registrada.</td></tr>'}</tbody></table></div></div>`;
}

/* ═══════════ DETALHE DA NOTA ═══════════ */
function rcAbrir(id) {
  const x = rcLinhas().find(l => String(l.r.id) === String(id));
  if (!x) return;
  _rc.aberto = x.r.id;
  const r = x.r;
  const info = (rot, v) => v ? `<div class="rc-inf"><span>${rot}</span><b>${v}</b></div>` : '';
  const quem = (ts, por) => ts ? `${rcHora(ts)}${por ? ` · ${esc(por)}` : ''}` : '';
  const probs = x.itens.filter(i => i.conf === 'problema');
  const temProb = r.conferencia === 'problema';
  $('rc-m-tit').innerHTML = `NF ${esc(r.nf)}${r.serie ? ` / ${esc(r.serie)}` : ''} · ${esc(r.emitente || 'remetente não informado')} ${rcTag(x.st)}`;
  $('rc-m-sub').innerHTML = `${typeof badgeFilial === 'function' ? badgeFilial(r.filial) : esc(r.filial || '')} ${r.natureza ? `· ${esc(r.natureza)}` : ''} ${r.chave ? `· <span class="mono">${esc(r.chave)}</span>` : ''}`;
  $('rc-m-corpo').innerHTML = `
    <div class="rc-infs">
      ${info('Chegou', quem(r.chegou_em, r.chegou_por) || '<span class="num-zero">não registrada</span>')}
      ${info('XML', quem(r.xml_em, r.xml_por) || '<span class="num-warn">falta importar</span>')}
      ${info('Conferido', quem(r.conferido_em, r.conferido_por))}
      ${info('Emissão', r.emissao ? rcDia(r.emissao) : '')}
      ${info('Transportadora', esc(r.transportadora || ''))}
      ${info('Placa · motorista', esc([r.placa, r.motorista].filter(Boolean).join(' · ')))}
      ${info('Volumes', r.volumes ? `${num(r.volumes)} ${esc(r.especie || '')}${r.peso ? ` · ${num(r.peso)} kg` : ''}` : '')}
      ${info('Valor', r.valor ? 'R$ ' + num(Math.round(r.valor)) : '')}
      ${info('Pedido', esc(r.pedido_ref || ''))}
      ${info('Armazém indicado', esc(r.armazem || ''))}
    </div>
    ${r.obs ? `<div class="aviso a-info"><span class="aviso-ico">i</span><div><b>Observação da chegada</b>${esc(r.obs)}</div></div>` : ''}
    ${temProb ? `<div class="aviso ${r.resolvido_em ? 'a-info' : 'a-neg'}"><span class="aviso-ico">${r.resolvido_em ? '✓' : '!'}</span><div>
      <b>${r.resolvido_em ? `Problema resolvido · ${quem(r.resolvido_em, r.resolvido_por)}` : 'Problema na conferência'}</b>
      ${probs.map(i => `<div>• <strong>${esc(i.conf_tipo || 'Problema')}</strong> em ${esc(i.descricao || i.codigo)}${i.lote ? ` · lote ${esc(i.lote)}` : ''}: nota ${rcQ(i.quantidade)} ${esc(i.un || '')}${i.conf_qtd !== null && i.conf_qtd !== undefined ? `, chegou ${rcQ(i.conf_qtd)}` : ''}${i.conf_obs ? ` — ${esc(i.conf_obs)}` : ''}</div>`).join('')}
      ${r.conf_obs ? `<div>• ${esc(r.conf_obs)}</div>` : ''}
      ${r.resolvido_em ? `<div style="margin-top:6px"><strong>Resolução:</strong> ${esc(r.resolucao || '')}</div>`
        : `<div class="rc-resolver"><textarea id="rc-resol" rows="2" placeholder="Como foi resolvido: carta de correção, nota nova, devolução, aceito com avaria…"></textarea>
           <button class="btn btn-primary btn-sm" onclick="rcResolver(${r.id})">Marcar como resolvido</button></div>`}</div></div>` : ''}
    <div class="section-title" style="margin:14px 0 6px">Itens da nota${r.xml_em ? '' : ' <span class="sub">(aparecem quando o XML for importado)</span>'}</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Produto</th><th>Lote</th><th>Fabricação / validade</th><th class="num">Na nota</th><th>Conferência</th><th>Guardado</th></tr></thead>
    <tbody>${x.itens.map(i => `<tr><td class="nome">${esc(i.descricao || i.codigo)}<div class="sub mono">${esc(i.codigo || '')}</div></td>
      <td class="mono">${esc(i.lote || '—')}</td><td class="mono">${i.dt_fabricacao ? 'fab. ' + rcDia(i.dt_fabricacao) : ''}<div>${i.dt_validade ? 'val. ' + rcDia(i.dt_validade) : ''}</div></td>
      <td class="num"><b>${rcQ(i.quantidade)}</b> <small class="sa-un">${esc(i.un || '')}</small></td>
      <td>${i.conf === 'ok' ? '<span class="tag t-ok">Ok</span>' : i.conf === 'problema' ? `<span class="tag t-neg">${esc(i.conf_tipo || 'Problema')}</span>${i.conf_qtd !== null && i.conf_qtd !== undefined ? `<div class="sub">chegou ${rcQ(i.conf_qtd)}</div>` : ''}` : '<span class="num-zero">—</span>'}</td>
      <td>${Number(i.guardado) ? `${rcQ(i.guardado)}<div class="sub mono">${(i.guardas || []).map(g => esc(g.pos)).join(', ')}</div>` : '<span class="num-zero">—</span>'}</td></tr>`).join('')
      || '<tr><td colspan="6" class="num-zero">Sem itens ainda.</td></tr>'}</tbody></table></div>
    <div class="section-title" style="margin:14px 0 6px">Entrada no ERP</div>
    ${x.erp.length ? `<div class="sub" style="margin-bottom:6px">Lançado por ${esc([...new Set(x.erp.map(e => e.usuario || e.usuario_import).filter(Boolean))].join(', ') || '—')} · ${esc([...new Set(x.erp.map(e => e.tes_desc).filter(Boolean))].join(', '))}</div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Lote</th><th>Produto</th><th class="num">XML</th><th class="num">ERP</th><th>Armazém</th><th>Confere?</th></tr></thead>
      <tbody>${x.cmp.map(c => `<tr><td class="mono">${esc(c.lote || '—')}</td><td>${esc(c.desc || '')}${c.codigo ? `<div class="sub mono">${esc(c.codigo)}</div>` : ''}</td>
        <td class="num">${c.xml ? `${rcQ(c.xml)} ${esc(c.unX)}` : '—'}</td><td class="num">${c.erp ? `${rcQ(c.erp)} ${esc(c.unE)}` : '—'}</td><td class="mono">${esc(c.arms.join(' · ') || '—')}</td>
        <td><span class="tag ${c.sit === 'ok' ? 't-ok' : 't-warn'}">${esc(RC_SIT_TXT[c.sit])}</span></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="hj-vazio">${r.xml_em || r.chegou_em ? 'Ainda não chegou no ERP. O robô das movimentações traz a nota de entrada assim que ela for lançada.' : '—'}</div>`}`;
  $('rc-m-pe').innerHTML = `${!r.cancelado ? `<button class="btn btn-ghost btn-sm" onclick="rcCancelar(${r.id})">Cancelar este recebimento</button>` : ''}
    <button class="btn btn-sm" onclick="rcFechar()">Fechar</button>`;
  abrirModal('modal-rc');
}
function rcFechar() { _rc.aberto = null; fecharModal('modal-rc'); }

async function rcResolver(id) {
  const txt = ($('rc-resol')?.value || '').trim();
  if (!txt) { toast('Escreva como o problema foi resolvido.', 'warn'); $('rc-resol')?.focus(); return; }
  const { error } = await sb.from('recebimento_nf').update({ resolvido_em:new Date().toISOString(), resolvido_por:rcQuem(), resolucao:txt, updated_at:new Date().toISOString() }).eq('id', id);
  if (error) { toast('Não deu para salvar: ' + error.message, 'err'); return; }
  toast('Problema marcado como resolvido.', 'ok');
  carregarRecebimento(true);
}
async function rcCancelar(id) {
  const x = (_rc.recs || []).find(r => r.id === id);
  if (!x || !confirm(`Cancelar o recebimento da NF ${x.nf}?\n\nEle sai das listas (fica no histórico como cancelado).`)) return;
  const { error } = await sb.from('recebimento_nf').update({ cancelado:true, cancelado_por:rcQuem(), updated_at:new Date().toISOString() }).eq('id', id);
  if (error) { toast('Não deu para cancelar: ' + error.message, 'err'); return; }
  toast(`Recebimento da NF ${x.nf} cancelado.`, 'ok');
  rcFechar(); carregarRecebimento(true);
}

/* ═══════════ IMPORTAR XML ═══════════
   Liga cada XML à chegada registrada (mesma filial e número). Sem
   chegada, cria a nota como "Esperando chegar". XML já importado
   (mesma chave) não entra de novo. */
async function rcImportarArquivos(files, forcar = false) {
  files = [...(files || [])].filter(f => /\.xml$/i.test(f.name));
  if (!files.length) { toast('Escolha arquivos .xml de NF-e.', 'warn'); return; }
  const rel = [];
  for (const f of files) {
    let x;
    try { x = rcLerXml(await f.text()); }
    catch (e) { rel.push({ arq:f.name, cls:'neg', txt:`não deu para ler: ${e.message}` }); continue; }
    try { rel.push({ arq:f.name, ...(await rcImportarUm(x, forcar)) }); }
    catch (e) { rel.push({ arq:f.name, cls:'neg', txt:`erro ao gravar: ${e.message}` }); }
  }
  _rc.rel = rel;
  _rc.relArquivos = files;
  await carregarRecebimento(true);
}
async function rcImportarUm(x, forcar) {
  const nfTxt = `NF ${x.nf}${x.serie ? '/' + x.serie : ''} · ${x.emitente}`;
  if (!x.filial) return { cls:'neg', txt:`${nfTxt}: o destinatário (${x.dest_nome}) não é Simbiose, Bioma nem Biagro.` };
  if (!x.forCruzAlta && !forcar) return { cls:'warn', txt:`${nfTxt}: a nota é para ${x.dest_mun} (${x.dest_nome}), não para Cruz Alta. Não importei.`, forcar:true };
  if (!x.itens.length) return { cls:'neg', txt:`${nfTxt}: o XML não tem itens.` };
  const agora = new Date().toISOString();
  // Já importado?
  if (x.chave) {
    const { data } = await sb.from('recebimento_nf').select('id').eq('chave', x.chave).limit(1);
    if (data?.length) return { cls:'mute', txt:`${nfTxt}: este XML já foi importado.` };
  }
  // Chegada registrada sem XML (mesma filial e número; remetente parecido, se houver mais de uma).
  const { data:cands, error:eC } = await sb.from('recebimento_nf').select('id, emitente, chegou_em, chegou_por, xml_em, cancelado').eq('filial', x.filial).eq('nf', x.nf);
  if (eC) throw eC;
  const livres = (cands || []).filter(c => !c.xml_em && !c.cancelado);
  const pal = String(x.emitente).toUpperCase().split(/\W+/).filter(p => p.length > 3);
  const nota = c => pal.filter(p => String(c.emitente || '').toUpperCase().includes(p)).length;
  const alvo = livres.length > 1 ? [...livres].sort((a, b) => nota(b) - nota(a))[0] : livres[0];
  const cab = { chave:x.chave, serie:x.serie || null, emitente_cnpj:x.emitente_cnpj, natureza:x.natureza, emissao:x.emissao,
    especie:x.especie || null, peso:x.peso, valor:x.valor, pedido_ref:x.pedido_ref || null, xml_em:agora, xml_por:rcQuem(), updated_at:agora };
  let recId;
  if (alvo) {
    // O que o conferente digitou vale; o XML completa o que ficou vazio.
    const atual = (await sb.from('recebimento_nf').select('*').eq('id', alvo.id).single()).data || {};
    for (const c of ['emitente', 'transportadora', 'placa', 'volumes']) if (!atual[c] && x[c]) cab[c] = x[c];
    const { error } = await sb.from('recebimento_nf').update(cab).eq('id', alvo.id);
    if (error) throw error;
    recId = alvo.id;
  } else {
    const { data, error } = await sb.from('recebimento_nf').insert({ ...cab, filial:x.filial, nf:x.nf, emitente:x.emitente,
      transportadora:x.transportadora || null, placa:x.placa || null, volumes:x.volumes }).select('id').single();
    if (error) throw error;
    recId = data.id;
  }
  const { error:eI } = await sb.from('recebimento_item').insert(x.itens.map(i => ({ rec_id:recId, n_item:i.n_item, codigo:i.codigo, descricao:i.descricao, un:i.un,
    quantidade:i.quantidade, lote:i.lote || null, dt_fabricacao:i.dt_fabricacao, dt_validade:i.dt_validade, valor:i.valor })));
  if (eI) throw eI;
  const semLote = x.itens.filter(i => !i.lote).length;
  return { cls:'ok', id:recId, txt:`${nfTxt}: ${x.itens.length} item(ns)${semLote ? ` (${semLote} sem lote no XML)` : ''} · ${alvo ? `ligado à chegada de ${rcHora(alvo.chegou_em)}${alvo.chegou_por ? ' (' + alvo.chegou_por + ')' : ''}` : 'a chegada ainda não foi registrada: fica "Esperando chegar"'}${x.forCruzAlta ? '' : ` · destino ${x.dest_mun}`}.` };
}
function rcRelatorioHtml() {
  if (!_rc.rel?.length) return '';
  const temForcar = _rc.rel.some(r => r.forcar);
  return `<div class="aviso a-info rc-rel"><span class="aviso-ico">▤</span><div><b>XML importado</b>
    ${_rc.rel.map(r => `<div class="rc-rel-l"><span class="tag t-${r.cls}">${r.cls === 'ok' ? 'ok' : r.cls === 'mute' ? 'já tinha' : r.cls === 'warn' ? 'atenção' : 'erro'}</span> ${esc(r.txt)}${r.id ? ` <a href="#" onclick="rcAbrir(${r.id});return false">abrir</a>` : ''}</div>`).join('')}
    <div style="margin-top:6px">${temForcar ? '<button class="btn btn-sm" onclick="rcImportarArquivos(_rc.relArquivos, true)">Importar assim mesmo os de outra cidade</button> ' : ''}<button class="btn btn-ghost btn-sm" onclick="_rc.rel=null;renderRecebimento()">Fechar</button></div></div></div>`;
}
function rcExportar() {
  const dados = _rc.export ? _rc.export() : [];
  if (!dados.length) { toast('Nada para exportar.', 'warn'); return; }
  if (typeof XLSX === 'undefined') { toast('O exportador de Excel não carregou.', 'err'); return; }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dados), 'Recebimento');
  XLSX.writeFile(wb, `recebimento-${rcIsoDias(0)}.xlsx`);
}
function rcPrepararDrop() {
  const d = $('rc-drop');
  if (!d || d._ok) return;
  d._ok = true;
  ['dragenter', 'dragover'].forEach(ev => d.addEventListener(ev, e => { e.preventDefault(); d.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => d.addEventListener(ev, e => { e.preventDefault(); d.classList.remove('over'); }));
  d.addEventListener('drop', e => rcImportarArquivos(e.dataTransfer.files));
}
