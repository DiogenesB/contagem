/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · RECEBIMENTO (painel)

   Todas as notas que chegaram (o conferente registra no celular):
   quais já deram entrada no ERP, quais estão paradas, o que falta
   guardar no drive e onde foi guardado. E as notas que entraram no
   ERP sem ninguém registrar a chegada.

   Depende de: comum.js, comum/recebimento.js.
   ═══════════════════════════════════════════════════════════════ */

const _rc = { recs:null, guardas:new Map(), erpIdx:new Map(), erpRows:[], erro:null, periodo:'30', filtro:'', q:'', carregado:0, carregando:null, aberto:null,
  f:{ de:'', ate:'', filial:'', transp:'', emit:'', arm:'', quem:'' } };
const RC_PERIODOS = [['7', '7 dias'], ['30', '30 dias'], ['90', '90 dias']];
const rcQuem = () => (typeof USUARIO !== 'undefined' && USUARIO?.nome) || (typeof QUEM !== 'undefined' && QUEM) || 'painel';
const rcIsoDias = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const rcTag = st => `<span class="tag t-${RC_STATUS[st].cls}">${esc(RC_STATUS[st].rot)}</span>`;
const rcQ = n => num(Math.round((Number(n) || 0) * 1000) / 1000);
const rcFil = f => typeof badgeFilial === 'function' ? badgeFilial(f) : esc(f || '');

/* ═══════════ CARGA ═══════════ */
async function carregarRecebimento(forcar = false) {
  if (_rc.carregando) return _rc.carregando;
  if (!forcar && _rc.recs && Date.now() - _rc.carregado < 60e3) { renderRecebimento(); return; }
  if (!_rc.recs && $('rc-corpo')) $('rc-corpo').innerHTML = '<div class="skeleton">carregando o recebimento…</div>';
  _rc.carregando = (async () => {
    try {
      // 180 dias de notas (o período filtra na tela; nota aberta aparece sempre).
      const recs = await buscarTudo(() => sb.from('recebimento_nf').select('*').gte('chegou_em', rcIsoDias(180)));
      const ids = recs.map(r => r.id);
      const guardas = [];
      for (let i = 0; i < ids.length; i += 150)
        guardas.push(...await buscarTudo(() => sb.from('recebimento_guarda').select('*').in('rec_id', ids.slice(i, i + 150))));
      // A nota de entrada pode ter emissão anterior à chegada: busca 15 dias antes da mais antiga.
      const maisVelha = recs.reduce((m, r) => { const d = String(r.chegou_em || '').slice(0, 10); return d && d < m ? d : m; }, rcIsoDias(Math.max(90, Number(_rc.periodo))));
      const d0 = new Date(maisVelha + 'T12:00'); d0.setDate(d0.getDate() - 15);
      const erp = await buscarTudo(() => sb.from('erp_mov')
        .select('id, tipo_mov, filial, nf, serie, codigo, descricao, lote, quantidade, um, armazem, emissao, cli_cod, cli_nome, cli_uf, usuario, usuario_import, tipo_prod, tes_desc, dt_validade')
        .eq('tipo_mov', 'Entrada').gte('emissao', d0.toISOString().slice(0, 10)));
      _rc.recs = recs;
      _rc.guardas = new Map();
      for (const g of guardas) (_rc.guardas.get(g.rec_id) || _rc.guardas.set(g.rec_id, []).get(g.rec_id)).push(g);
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

/* Cada nota com o que entrou no ERP, o guardado e a situação. */
function rcLinhas() {
  return (_rc.recs || []).map(r => {
    const erp = rcErpDaNota(r, _rc.erpIdx);
    const itens = rcItens(erp, _rc.guardas.get(r.id) || []);
    const st = rcStatus(r, itens);
    const tot = itens.reduce((s, i) => s + i.quantidade, 0);
    const guard = itens.reduce((s, i) => s + Math.min(i.guardado, i.quantidade), 0);
    const arms = [...new Set(itens.map(i => i.armazem))];
    return { r, erp, itens, st, tot, guard, arms, tempo:rcTempos(r, itens), parada:rcParada(r, itens), armDif:!!(r.armazem && arms.some(a => a !== normalizarArmazem(r.armazem))) };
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

/* Contador do menu: notas paradas (chegaram e não deram entrada no ERP há mais de 24 h). */
function rcBadge(n) {
  const el = $('nc-recebimento');
  if (!el) return;
  el.textContent = n; el.className = 'nav-count' + (n ? ' alerta' : '');
}
async function rcContar() {
  try {
    const { data, error } = await sb.from('recebimento_nf').select('id').eq('cancelado', false)
      .lte('chegou_em', new Date(Date.now() - RC_HORAS_PARADA * 3600e3).toISOString()).gte('chegou_em', rcIsoDias(30));
    if (error) throw error;
    if (!data?.length) { rcBadge(0); return; }
    // Pode ter nota parada: só olhando o ERP dá para saber, então carrega.
    await carregarRecebimento(true);
  } catch { rcBadge(0); }
}

/* ═══════════ TELA ═══════════ */
function rcSet(campo, v) {
  _rc[campo] = _rc[campo] === v && campo === 'filtro' ? '' : v;
  if (campo === 'periodo') { _rc.f.de = ''; _rc.f.ate = ''; }
  renderRecebimento();
}
function rcFiltro(campo, v) { _rc.f[campo] = v; renderRecebimento(); }
function rcLimpar() { _rc.f = { de:'', ate:'', filial:'', transp:'', emit:'', arm:'', quem:'' }; _rc.q = ''; _rc.filtro = ''; renderRecebimento(); }
const rcTemFiltro = () => Object.values(_rc.f).some(Boolean) || !!_rc.q || !!_rc.filtro;
const rcSel = (campo, rot, ops) => `<label class="rc-sel"><span>${rot}</span><select onchange="rcFiltro('${campo}', this.value)"><option value="">Todos</option>${ops.map(([v, t]) => `<option value="${esc(v)}" ${_rc.f[campo] === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;

function renderRecebimento() {
  const corpo = $('rc-corpo');
  if (!_rc.erro && _rc.recs) rcBadge(rcLinhas().filter(x => x.parada).length);
  if (!corpo) return;
  if (_rc.erro) {
    const semTabela = /recebimento_|relation|schema cache|PGRST2/i.test(String(_rc.erro.message || _rc.erro.code || ''));
    corpo.innerHTML = `<div class="aviso a-warn"><span class="aviso-ico">!</span><div><b>${semTabela ? 'O recebimento ainda não está no banco' : 'Não deu para carregar'}</b>
      ${semTabela ? 'Rode o <code>sql/migracao-recebimento.sql</code> no SQL Editor do Supabase (uma vez).' : esc(_rc.erro.message || _rc.erro)}</div></div>`;
    $('rc-kpis').innerHTML = '';
    return;
  }
  if (!_rc.recs) return;
  const f = _rc.f;
  const livre = !!(f.de || f.ate);
  const desde = f.de || rcIsoDias(Number(_rc.periodo) - 1), ate = f.ate || rcIsoDias(0);
  const todas = rcLinhas();
  const uniq = (fn, rot = v => v) => [...new Set(todas.map(fn).flat().filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'pt-BR')).map(v => [v, rot(v)]);
  $('rc-ctrl').innerHTML = `<div class="seg">${RC_PERIODOS.map(([v, t]) => `<button class="${!livre && _rc.periodo === v ? 'active' : ''}" onclick="rcSet('periodo','${v}')">${t}</button>`).join('')}</div>
    <div class="an-intervalo${livre ? ' on' : ''}" role="group" aria-label="Período de … até …">
      <label>De <input type="date" class="bo-data" value="${desde}" max="${rcIsoDias(0)}" onchange="rcFiltro('de', this.value)"></label>
      <label>até <input type="date" class="bo-data" value="${ate}" max="${rcIsoDias(0)}" onchange="rcFiltro('ate', this.value)"></label>
    </div>
    <input type="search" class="mv-busca" id="rc-busca" placeholder="NF, remetente, transportadora, placa, produto ou lote" value="${esc(_rc.q)}"
      oninput="_rc.q=this.value;clearTimeout(_rc.t);_rc.t=setTimeout(()=>{renderRecebimento();const e=$('rc-busca');if(e){e.focus();e.setSelectionRange(e.value.length,e.value.length);}},300)">
    <div class="rc-filtros">
      ${rcSel('filial', 'Filial', uniq(x => x.r.filial, v => filialCurta(v)))}
      ${rcSel('transp', 'Transportadora', uniq(x => x.r.transportadora))}
      ${rcSel('emit', 'Remetente', uniq(x => x.r.emitente))}
      ${rcSel('arm', 'Armazém', uniq(x => [...x.arms, normalizarArmazem(x.r.armazem || '')]))}
      ${rcSel('quem', 'Registrou', uniq(x => x.r.chegou_por))}
      ${rcTemFiltro() ? '<button class="btn btn-sm btn-ghost" onclick="rcLimpar()">Limpar filtros</button>' : ''}
    </div>`;
  const passa = x => (!f.filial || x.r.filial === f.filial) && (!f.transp || x.r.transportadora === f.transp) && (!f.emit || x.r.emitente === f.emit)
    && (!f.arm || x.arms.includes(f.arm) || normalizarArmazem(x.r.armazem || '') === f.arm) && (!f.quem || x.r.chegou_por === f.quem);
  // No período ou ainda em aberto (aberta não some por ser antiga, a não ser com período livre).
  const noPer = x => { const d = String(x.r.chegou_em).slice(0, 10); return d >= desde && d <= ate; };
  const vis = todas.filter(x => passa(x) && (noPer(x) || (!livre && ['erp', 'guardar'].includes(x.st))));
  const semCheg = rcSemChegada(todas, desde > RC_INICIO ? desde : RC_INICIO).filter(x => (!f.filial || String(x.r.filial).trim() === f.filial)
    && String(x.r.emissao).slice(0, 10) <= ate && (!f.arm || x.rs.some(r => normalizarArmazem(r.armazem) === f.arm)));
  const paradas = vis.filter(x => x.parada);
  const n = st => vis.filter(x => x.st === st).length;
  const cart = (id, rot, v, sub, cls = '') => `<button class="mv-cart rc-cart ${cls}${_rc.filtro === id ? ' on' : ''}" onclick="rcSet('filtro','${id}')">
    <span class="mv-cart-t">${rot}</span><b>${num(v)}</b><small>${sub}</small></button>`;
  $('rc-kpis').innerHTML = `<div class="mv-carts">
    ${cart('erp', 'Aguardando entrada no ERP', n('erp'), paradas.length ? `<span class="num-neg">${num(paradas.length)} parada(s) há +${RC_HORAS_PARADA} h</span>` : 'o robô marca sozinho', paradas.length ? 'rc-neg' : '')}
    ${cart('guardar', 'Para guardar', n('guardar'), 'deu entrada, falta o drive')}
    ${cart('guardada', 'Guardadas', n('guardada'), livre ? `de ${rcDia(desde)} a ${rcDia(ate)}` : `nos últimos ${_rc.periodo} dias`)}
    ${cart('semcheg', 'Entrou no ERP sem chegada', semCheg.length, 'ninguém registrou no celular', semCheg.length ? 'rc-warn' : '')}
  </div>`;

  if (_rc.filtro === 'semcheg') { corpo.innerHTML = rcHtmlSemChegada(semCheg); return; }
  const q = _rc.q.trim().toUpperCase();
  const lis = vis.filter(x => (!_rc.filtro || x.st === _rc.filtro) && (!q || [x.r.nf, x.r.emitente, x.r.transportadora, x.r.placa, x.r.motorista,
    ...x.itens.flatMap(i => [i.descricao, i.codigo, i.lote])].some(v => String(v || '').toUpperCase().includes(q))))
    .sort((a, b) => (_rc.filtro ? 0 : RC_STATUS[a.st].ordem - RC_STATUS[b.st].ordem) || (b.parada - a.parada) || String(b.r.chegou_em).localeCompare(String(a.r.chegou_em)));
  _rc.export = () => lis.map(x => ({ Chegada:rcHora(x.r.chegou_em), Registrou:x.r.chegou_por || '', NF:x.r.nf, Serie:x.r.serie, Filial:x.r.filial, Remetente:x.r.emitente,
    Transportadora:x.r.transportadora, Placa:x.r.placa, Motorista:x.r.motorista, 'Armazém indicado':x.r.armazem,
    'Entrada no ERP':x.erp.length ? 'sim' : 'não', 'Armazém ERP':x.arms.join(' '), 'Lançado por':[...new Set(x.erp.map(e => e.usuario).filter(Boolean))].join(', '),
    Guardado:x.tot ? `${rcQ(x.guard)} de ${rcQ(x.tot)}` : '', Vagas:x.itens.flatMap(i => i.guardas.map(g => g.posicao)).join(' '), Situacao:RC_STATUS[x.st].rot, 'Até o ERP (h)':x.tempo.ateErp === null ? '' : Math.round(x.tempo.ateErp * 10) / 10,
    'Até guardar (h)':x.tempo.ateGuardar === null ? '' : Math.round(x.tempo.ateGuardar * 10) / 10, 'Total (h)':x.tempo.total === null ? '' : Math.round(x.tempo.total * 10) / 10, Obs:x.r.obs || '' }));
  const p = fatiar('rc-lista', lis, _rc.filtro + q + desde + ate + JSON.stringify(f) + lis.length);
  corpo.innerHTML = `<div class="panel"><div class="panel-head"><div><div class="section-title">${_rc.filtro ? esc(RC_STATUS[_rc.filtro].rot) : 'Notas que chegaram'}</div>
      <div class="section-note">${num(lis.length)} nota(s)${_rc.filtro ? ` · <a href="#" onclick="rcSet('filtro','${_rc.filtro}');return false">ver todas</a>` : ' · as abertas primeiro'}</div></div></div>
    <div class="tbl-wrap"><table class="tbl rc-tbl"><thead><tr><th>Chegada</th><th>NF</th><th>Remetente</th><th>Transportadora</th><th>Entrada no ERP</th><th class="num">Guardado</th><th>Situação</th></tr></thead>
    <tbody>${p.itens.map(x => `<tr class="rc-lin" onclick="rcAbrir(${x.r.id})">
      <td class="mono">${rcHora(x.r.chegou_em)}<div class="sub">${esc(x.r.chegou_por || '')}</div></td>
      <td class="mono"><b>${esc(x.r.nf)}</b>${x.r.serie ? `<span class="sub"> / ${esc(x.r.serie)}</span>` : ''}<div class="sub">${rcFil(x.r.filial)}</div></td>
      <td><div class="mv-corta" title="${esc(x.r.emitente || '')}">${esc(x.r.emitente || '—')}</div>${x.r.obs ? `<div class="sub mv-corta" title="${esc(x.r.obs)}">obs.: ${esc(x.r.obs)}</div>` : ''}</td>
      <td><div class="mv-corta">${esc(x.r.transportadora || '—')}</div><div class="sub mono">${esc(x.r.placa || '')}</div></td>
      <td>${x.erp.length ? `<span class="tag t-ok">Deu entrada</span>${x.tempo.ateErp !== null ? ` <span class="sub">em ${rcHoras(x.tempo.ateErp)}</span>` : ''}<div class="sub">${esc(x.arms.join(' · '))}${x.armDif ? ` <span class="num-neg">(indicado ${esc(x.r.armazem)})</span>` : ''}</div>`
        : x.st === 'cancelada' ? '—' : `<span class="${x.parada ? 'num-neg' : 'num-zero'}">${x.parada ? `parada há ${num(Math.floor((Date.now() - new Date(x.r.chegou_em)) / 3600e3))} h` : 'ainda não'}</span>`}</td>
      <td class="num">${x.tot ? `${rcQ(x.guard)} <small class="sa-un">de ${rcQ(x.tot)}</small>` : '—'}${x.tempo.total !== null ? `<div class="sub">tudo em ${rcHoras(x.tempo.total)}</div>` : ''}</td>
      <td>${rcTag(x.st)}</td></tr>`).join('') || `<tr><td colspan="7" class="num-zero">${_rc.recs.length ? 'Nada com esses filtros.' : 'Nenhuma nota ainda. O conferente registra a chegada no celular (Receber).'}</td></tr>`}</tbody></table></div>
    ${barraPag('rc-lista', p, 'nota(s)')}</div>`;
}

function rcHtmlSemChegada(ls) {
  _rc.export = () => ls.map(x => ({ Emissao:String(x.r.emissao).slice(0, 10), NF:rcNf(x.r.nf), Filial:x.r.filial, Remetente:x.r.cli_nome, Itens:x.rs.length,
    Lotes:[...new Set(x.rs.map(r => r.lote).filter(Boolean))].join(' '), Armazem:[...new Set(x.rs.map(r => normalizarArmazem(r.armazem)))].join(' '), 'Lançado por':x.r.usuario || '' }));
  return `<div class="panel"><div class="panel-head"><div><div class="section-title">Entrou no ERP sem registro de chegada</div>
    <div class="section-note">notas de entrada de PA e ME no período (a partir de ${rcDia(RC_INICIO)}, quando o recebimento começou) que ninguém registrou no celular · <a href="#" onclick="rcSet('filtro','semcheg');return false">voltar</a></div></div></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>NF</th><th>Remetente</th><th>Itens</th><th>Armazém</th><th>Lançado por</th><th></th></tr></thead>
    <tbody>${ls.map(x => `<tr><td class="mono"><b>${esc(rcNf(x.r.nf))}</b><div class="sub">NF de ${rcDia(x.r.emissao)} · ${esc(filialCurta(x.r.filial))}</div></td>
      <td>${esc(x.r.cli_nome || '—')}${x.r.cli_uf ? ` <span class="sub">${esc(x.r.cli_uf)}</span>` : ''}<div class="sub">${esc(x.r.tes_desc || '')}</div></td>
      <td>${x.rs.map(r => `<div>${esc(r.descricao || r.codigo)} <span class="sub mono">${esc(r.lote || '')} · ${rcQ(r.quantidade)} ${esc(rcUn(r.um))}</span></div>`).join('')}</td>
      <td class="mono">${esc([...new Set(x.rs.map(r => normalizarArmazem(r.armazem)))].join(' · '))}</td><td>${esc(x.r.usuario || x.r.usuario_import || '—')}</td>
      <td><button class="btn btn-sm" onclick='rcNovaChegada(${JSON.stringify({ nf:rcNf(x.r.nf), serie:x.r.serie || '', filial:String(x.r.filial || '').trim(), emitente:x.r.cli_nome || '', armazem:normalizarArmazem(x.rs[0].armazem) }).replace(/'/g, '&#39;')})'>Registrar chegada</button></td></tr>`).join('')
      || '<tr><td colspan="6" class="num-zero">Nenhuma: toda nota de entrada do período tem a chegada registrada.</td></tr>'}</tbody></table></div></div>`;
}

/* ═══════════ DETALHE DA NOTA ═══════════ */
function rcAbrir(id) {
  const x = rcLinhas().find(l => String(l.r.id) === String(id));
  if (!x) return;
  _rc.aberto = x.r.id;
  const r = x.r;
  const info = (rot, v) => v ? `<div class="rc-inf"><span>${rot}</span><b>${v}</b></div>` : '';
  $('rc-m-tit').innerHTML = `NF ${esc(r.nf)}${r.serie ? ` / ${esc(r.serie)}` : ''} · ${esc(r.emitente || 'remetente não informado')} ${rcTag(x.st)}`;
  $('rc-m-sub').innerHTML = `${rcFil(r.filial)}${x.erp.length ? ` · lançada por ${esc([...new Set(x.erp.map(e => e.usuario || e.usuario_import).filter(Boolean))].join(', ') || '—')} · ${esc([...new Set(x.erp.map(e => e.tes_desc).filter(Boolean))].join(', '))}` : ''}`;
  $('rc-m-corpo').innerHTML = `
    <div class="rc-infs">
      ${info('Chegou', `${rcHora(r.chegou_em)}${r.chegou_por ? ` · ${esc(r.chegou_por)}` : ''}`)}
      ${info('Editado', r.editado_em ? `${rcHora(r.editado_em)}${r.editado_por ? ` · ${esc(r.editado_por)}` : ''}` : '')}
      ${info('Transportadora', esc(r.transportadora || ''))}
      ${info('Placa · motorista', esc([r.placa, r.motorista].filter(Boolean).join(' · ')))}
      ${info('Armazém indicado', esc(r.armazem || ''))}
      ${info('Entrada no ERP', x.erp.length ? `NF de ${rcDia(x.erp[0].emissao)} · ${esc(x.arms.join(' · '))}${r.erp_visto_em ? ` · vista ${rcHora(r.erp_visto_em)}` : ''}` : '')}
      ${info('Chegada → ERP', x.tempo.ateErp !== null ? rcHoras(x.tempo.ateErp) : '')}
      ${info('ERP → guardado', x.tempo.ateGuardar !== null ? rcHoras(x.tempo.ateGuardar) : '')}
      ${info('Chegada → guardado', x.tempo.total !== null ? rcHoras(x.tempo.total) : '')}
    </div>
    ${r.obs ? `<div class="aviso a-info"><span class="aviso-ico">i</span><div><b>Observação da chegada</b>${esc(r.obs)}</div></div>` : ''}
    ${x.armDif ? `<div class="aviso a-warn"><span class="aviso-ico">!</span><div><b>Armazém diferente</b>O conferente indicou o ${esc(r.armazem)} e a nota entrou no ${esc(x.arms.join(' e '))}.</div></div>` : ''}
    <div class="section-title" style="margin:14px 0 6px">Itens</div>
    ${x.itens.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Produto</th><th>Lote</th><th>Validade</th><th>Armazém</th><th class="num">Entrou</th><th class="num">Guardado</th><th>Vagas</th></tr></thead>
    <tbody>${x.itens.map(i => `<tr><td class="nome">${esc(i.descricao || i.codigo)}<div class="sub mono">${esc(i.codigo)}</div></td>
      <td class="mono">${esc(i.lote || '—')}</td><td class="mono">${rcDia(i.validade)}</td><td class="mono">${esc(i.armazem)}</td>
      <td class="num"><b>${rcQ(i.quantidade)}</b> <small class="sa-un">${esc(i.un)}</small></td>
      <td class="num">${rcQ(i.guardado)}${i.falta > 0.001 ? `<div class="sub num-neg">falta ${rcQ(i.falta)}${i.drive ? '' : ' (pavilhão)'}</div>` : ''}</td>
      <td>${i.guardas.length ? i.guardas.map(g => `<span class="mono">${esc(g.posicao)}</span> <span class="sub">${rcQ(g.quantidade)} · ${esc(g.feito_por || '')} · ${rcHora(g.created_at)}</span>`).join('<br>') : '<span class="num-zero">—</span>'}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="hj-vazio">A nota ainda não deu entrada no ERP. Os itens aparecem aqui quando o robô das movimentações trouxer a nota lançada.</div>`}`;
  $('rc-m-pe').innerHTML = `${!r.cancelado ? `<button class="btn btn-ghost btn-sm" onclick="rcCancelar(${r.id})">Cancelar este recebimento</button>
    <button class="btn btn-sm" onclick="rcEditar(${r.id})">Editar</button>` : ''}
    <button class="btn btn-sm" onclick="rcFechar()">Fechar</button>`;
  abrirModal('modal-rc');
}
function rcFechar() { _rc.aberto = null; fecharModal('modal-rc'); }

async function rcCancelar(id) {
  const x = (_rc.recs || []).find(r => r.id === id);
  if (!x || !confirm(`Cancelar o recebimento da NF ${x.nf}?\n\nEle sai das listas (fica no histórico como cancelado).`)) return;
  const { error } = await sb.from('recebimento_nf').update({ cancelado:true, cancelado_por:rcQuem(), updated_at:new Date().toISOString() }).eq('id', id);
  if (error) { toast('Não deu para cancelar: ' + error.message, 'err'); return; }
  toast(`Recebimento da NF ${x.nf} cancelado.`, 'ok');
  rcFechar(); carregarRecebimento(true);
}
/* ═══════════ REGISTRAR CHEGADA PELO PAINEL ═══════════
   O mesmo do celular (Receber), para quem está no computador ou para
   registrar depois: a data e a hora da chegada podem ser ajustadas.
   pre: dados para já vir preenchido (da lista "entrou no ERP sem chegada"). */
// Corrigir uma chegada lançada errada: o mesmo formulário, já preenchido.
function rcEditar(id) {
  const r = (_rc.recs || []).find(x => x.id === id);
  if (r) rcNovaChegada(r, r.id);
}
async function rcNovaChegada(pre = {}, editId = null) {
  await rcCadastro();
  _rc.editando = editId;
  const paraInput = d => new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
  const agora = new Date(); agora.setSeconds(0, 0);
  const max = paraInput(agora);
  const local = editId && pre.chegou_em ? paraInput(new Date(pre.chegou_em)) : max;
  const doGrupo = RC_REMETENTES_TODOS.includes(pre.emitente);
  // Transportadoras e clientes: o cadastro (cresce sozinho) + o que já foi digitado.
  const clientes = rcSugestoes('cliente', _rc.recs || []);
  const transps = rcSugestoes('transportadora', _rc.recs || []);
  const filiais = (typeof FILIAIS !== 'undefined' ? FILIAIS : []).map(f => `<option value="${f.codigos[0]}" ${f.codigos.includes(pre.filial) ? 'selected' : ''}>${esc(f.nome)}</option>`).join('');
  const cliente = !!pre.emitente && !doGrupo;
  $('rc-m-tit').innerHTML = editId ? `Editar chegada da NF ${esc(pre.nf)}` : 'Registrar chegada de nota';
  $('rc-m-sub').innerHTML = editId ? `Registrada por ${esc(pre.chegou_por || '—')} em ${rcHora(pre.chegou_em)}. Quem corrige fica gravado com o seu nome.`
    : 'Só notas de PA e ME. Quem registra fica gravado com o seu nome.';
  $('rc-m-corpo').innerHTML = `<div class="rc-form">
    <label>Número da NF *<input type="text" id="rc-c-nf" inputmode="numeric" autocomplete="off" value="${esc(pre.nf || '')}"></label>
    <label><span>Série <span class="opt">(opcional)</span></span><input type="text" id="rc-c-serie" value="${esc(pre.serie || '')}"></label>
    <label>Filial que recebe *<select id="rc-c-fil"><option value="">Escolha…</option>${filiais}</select></label>
    <label>Chegou em *<input type="datetime-local" id="rc-c-quando" value="${local}" max="${max}"></label>
    <label class="rc-full">Remetente (quem mandou) *
      <select id="rc-c-rem" onchange="$('rc-c-cli').hidden=this.value!=='__cliente'">
        <option value="">Escolha…</option>
        ${RC_REMETENTES.map(([g, ls]) => `<optgroup label="${esc(g)}">${ls.map(n => `<option ${pre.emitente === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</optgroup>`).join('')}
        <option value="__cliente" ${cliente ? 'selected' : ''}>Cliente (digitar o nome)</option>
      </select></label>
    <label class="rc-full" id="rc-c-cli" ${cliente ? '' : 'hidden'}>Nome do cliente *<input type="text" id="rc-c-emit" list="rc-dl-cli" autocomplete="off" value="${esc(cliente ? pre.emitente : '')}" placeholder="escolha ou digite um novo" style="text-transform:uppercase">
      <datalist id="rc-dl-cli">${clientes.map(c => `<option value="${esc(c)}">`).join('')}</datalist></label>
    <label>Transportadora<input type="text" id="rc-c-transp" list="rc-dl-transp" autocomplete="off" placeholder="escolha ou digite uma nova" style="text-transform:uppercase" value="${esc(pre.transportadora || '')}"><datalist id="rc-dl-transp">${transps.map(c => `<option value="${esc(c)}">`).join('')}</datalist></label>
    <label>Placa<input type="text" id="rc-c-placa" autocomplete="off" style="text-transform:uppercase" value="${esc(pre.placa || '')}"></label>
    <label><span>Motorista <span class="opt">(opcional)</span></span><input type="text" id="rc-c-mot" autocomplete="off" value="${esc(pre.motorista || '')}"></label>
    <label>Armazém de destino<select id="rc-c-arm"><option value="">—</option>${RC_ARMAZENS.map(a => `<option ${pre.armazem === a ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
    <label><span>Observação <span class="opt">(opcional)</span></span><input type="text" id="rc-c-obs" placeholder="ex.: lona rasgada, palete tombado" value="${esc(pre.obs || '')}"></label>
  </div>`;
  $('rc-m-pe').innerHTML = editId
    ? `<button class="btn btn-ghost btn-sm" onclick="rcAbrir(${editId})">Voltar</button><button class="btn btn-primary btn-sm" id="rc-c-ok" onclick="rcSalvarChegada()">Salvar alterações</button>`
    : `<button class="btn btn-ghost btn-sm" onclick="rcFechar()">Cancelar</button><button class="btn btn-primary btn-sm" id="rc-c-ok" onclick="rcSalvarChegada()">Registrar chegada</button>`;
  _rc.aberto = null;
  abrirModal('modal-rc');
  setTimeout(() => (editId ? $('rc-c-nf') : pre.nf ? $('rc-c-transp') : $('rc-c-nf'))?.focus(), 80);
}
async function rcSalvarChegada() {
  const nf = rcNf($('rc-c-nf').value);
  const filial = $('rc-c-fil').value;
  const rem = $('rc-c-rem').value;
  const emit = rem === '__cliente' ? rcNomeCad($('rc-c-emit').value) : rem;
  const transp = rcNomeCad($('rc-c-transp').value);
  const quando = $('rc-c-quando').value ? new Date($('rc-c-quando').value) : null;
  if (!nf) { toast('Digite o número da NF.', 'err'); $('rc-c-nf').focus(); return; }
  if (!filial) { toast('Escolha a filial que recebe.', 'err'); return; }
  if (!emit) { toast(rem === '__cliente' ? 'Digite o nome do cliente.' : 'Escolha o remetente.', 'err'); return; }
  if (!quando || isNaN(quando)) { toast('Informe quando chegou.', 'err'); return; }
  if (quando.getTime() > Date.now() + 60e3) { toast('A chegada não pode ser no futuro.', 'err'); return; }
  const editId = _rc.editando;
  const antes = editId ? (_rc.recs || []).find(r => r.id === editId) : null;
  $('rc-c-ok').disabled = true;
  try {
    const { data, error:eB } = await sb.from('recebimento_nf').select('id, chegou_em, chegou_por, emitente').eq('filial', filial).eq('nf', nf).eq('cancelado', false);
    if (eB) throw eB;
    const ja = (data || []).filter(r => r.id !== editId)[0];
    if (ja && !confirm(`A NF ${nf} já teve a chegada registrada em ${rcHora(ja.chegou_em)}${ja.chegou_por ? ' por ' + ja.chegou_por : ''} (${ja.emitente || ''}).\n\nÉ outra nota com o mesmo número (outro remetente)?`)) { $('rc-c-ok').disabled = false; return; }
    const dados = { filial, nf, serie:$('rc-c-serie').value.trim() || null, emitente:emit,
      transportadora:transp || null, placa:$('rc-c-placa').value.trim().toUpperCase() || null, motorista:$('rc-c-mot').value.trim() || null,
      armazem:$('rc-c-arm').value || null, obs:$('rc-c-obs').value.trim() || null, chegou_em:quando.toISOString() };
    const erpNota = rcErpDaNota({ filial, nf, emitente:emit }, _rc.erpIdx);
    if (antes) {
      // Corrigiu a NF/filial/remetente: a hora em que a nota entrou no ERP
      // é refeita (a hora que o robô trouxe a nota, nunca antes da chegada).
      if (!erpNota.length) dados.erp_visto_em = null;
      else if (!antes.erp_visto_em || filial !== antes.filial || nf !== antes.nf || emit !== antes.emitente) {
        let visto = null;
        try {
          const { data:im } = await sb.from('erp_mov').select('importado_em').in('id', erpNota.map(e => e.id)).order('importado_em').limit(1);
          visto = im?.[0]?.importado_em || null;
        } catch { /* sem a coluna: usa a chegada */ }
        dados.erp_visto_em = new Date(Math.max(quando.getTime(), visto ? new Date(visto).getTime() : 0)).toISOString();
      } else if (new Date(antes.erp_visto_em) < quando) dados.erp_visto_em = quando.toISOString();
      dados.updated_at = dados.editado_em = new Date().toISOString();
      dados.editado_por = rcQuem();
      const { error } = await sb.from('recebimento_nf').update(dados).eq('id', antes.id);
      if (error) throw error;
    } else {
      // Já estava no ERP quando registrou: a hora da entrada não dá para saber, conta junto com a chegada.
      const { error } = await sb.from('recebimento_nf').insert({ ...dados, chegou_por:rcQuem(), erp_visto_em:erpNota.length ? quando.toISOString() : null });
      if (error) throw error;
    }
    await rcCadastrar('transportadora', transp, rcQuem());
    if (rem === '__cliente') await rcCadastrar('cliente', emit, rcQuem());
    toast(antes ? `Chegada da NF ${nf} corrigida.` : `Chegada da NF ${nf} registrada.`, 'ok');
    _rc.editando = null;
    rcFechar();
    await carregarRecebimento(true);
    if (antes) rcAbrir(antes.id);
  } catch (e) {
    toast('Não deu para salvar: ' + (e.message || e), 'err', 6000);
    $('rc-c-ok').disabled = false;
  }
}
/* ═══════════ CADASTROS (transportadoras e clientes) ═══════════
   O que foi cadastrado sozinho nas chegadas: corrigir o nome (vale
   também nas notas já registradas) ou excluir. */
async function rcCadastros(aba) {
  if (aba) _rc.cadAba = aba;
  const tipo = _rc.cadAba ||= 'transportadora';
  const cad = await rcCadastro(true);
  _rc.aberto = null;
  $('rc-m-tit').innerHTML = 'Transportadoras e clientes';
  $('rc-m-sub').innerHTML = 'Cadastrados sozinhos quando alguém digita um nome novo na chegada. Corrija os escritos errados aqui.';
  if (!cad.ok) {
    $('rc-m-corpo').innerHTML = `<div class="aviso a-warn"><span class="aviso-ico">!</span><div><b>O cadastro ainda não está no banco</b>Rode o <code>sql/migracao-recebimento-cadastro.sql</code> no Supabase.</div></div>`;
  } else {
    const usos = new Map();
    for (const r of _rc.recs || []) { const v = rcNomeCad(tipo === 'transportadora' ? r.transportadora : r.emitente); if (v) usos.set(v, (usos.get(v) || 0) + 1); }
    const ls = cad[tipo] || [];
    $('rc-m-corpo').innerHTML = `<div class="seg" style="margin-bottom:12px">${[['transportadora', 'Transportadoras'], ['cliente', 'Clientes']].map(([v, t]) =>
        `<button class="${tipo === v ? 'active' : ''}" onclick="rcCadastros('${v}')">${t} <span class="sub">${num((cad[v] || []).length)}</span></button>`).join('')}</div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Nome</th><th>Origem</th><th class="num">Notas (180 dias)</th><th></th></tr></thead>
      <tbody>${ls.map(r => `<tr><td>${esc(r.nome)}</td><td class="sub">${r.origem === 'erp' ? 'devolução no ERP' : 'digitado'}</td><td class="num">${num(usos.get(r.nome) || 0)}</td>
        <td style="text-align:right;white-space:nowrap"><button class="btn btn-sm btn-ghost" onclick="rcCadRenomear(${r.id})">Corrigir nome</button>
        <button class="btn btn-sm btn-ghost" onclick="rcCadExcluir(${r.id})">Excluir</button></td></tr>`).join('')
        || `<tr><td colspan="4" class="num-zero">Nenhum ainda: entra sozinho quando alguém digita um nome novo na chegada.</td></tr>`}</tbody></table></div>`;
  }
  $('rc-m-pe').innerHTML = '<button class="btn btn-sm" onclick="rcFechar()">Fechar</button>';
  abrirModal('modal-rc');
}
async function rcCadRenomear(id) {
  const tipo = _rc.cadAba, r = (_rcCad.lista?.[tipo] || []).find(x => x.id === id);
  if (!r) return;
  const novo = rcNomeCad(prompt(`Nome correto para "${r.nome}":`, r.nome));
  if (!novo || novo === r.nome) return;
  const col = tipo === 'transportadora' ? 'transportadora' : 'emitente';
  try {
    const ja = (_rcCad.lista[tipo] || []).find(x => x.nome === novo && x.id !== id);
    if (ja) {
      // Já existe com o nome certo: junta (apaga o errado).
      if (!confirm(`"${novo}" já está cadastrado. Juntar "${r.nome}" nele?`)) return;
      const { error } = await sb.from('recebimento_cadastro').delete().eq('id', id);
      if (error) throw error;
    } else {
      const { error } = await sb.from('recebimento_cadastro').update({ nome:novo }).eq('id', id);
      if (error) throw error;
    }
    // As notas que tinham o nome errado passam a ter o certo.
    const { error:eN } = await sb.from('recebimento_nf').update({ [col]:novo, updated_at:new Date().toISOString() }).ilike(col, r.nome.replace(/[\\%_]/g, '\\$&'));
    if (eN) throw eN;
    toast(`Corrigido para "${novo}".`, 'ok');
    await carregarRecebimento(true);
    rcCadastros();
  } catch (e) { toast('Não deu para corrigir: ' + (e.message || e), 'err', 6000); }
}
async function rcCadExcluir(id) {
  const tipo = _rc.cadAba, r = (_rcCad.lista?.[tipo] || []).find(x => x.id === id);
  if (!r || !confirm(`Excluir "${r.nome}" do cadastro?\n\nAs notas já registradas continuam com esse nome; ele só some da lista.`)) return;
  const { error } = await sb.from('recebimento_cadastro').delete().eq('id', id);
  if (error) { toast('Não deu para excluir: ' + error.message, 'err'); return; }
  toast(`"${r.nome}" excluído do cadastro.`, 'ok');
  rcCadastros();
}
function rcExportar() {
  const dados = _rc.export ? _rc.export() : [];
  if (!dados.length) { toast('Nada para exportar.', 'warn'); return; }
  if (typeof XLSX === 'undefined') { toast('O exportador de Excel não carregou.', 'err'); return; }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dados), 'Recebimento');
  XLSX.writeFile(wb, `recebimento-${rcIsoDias(0)}.xlsx`);
}
