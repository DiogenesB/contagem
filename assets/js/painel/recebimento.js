/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · RECEBIMENTO (painel)

   Todas as notas que chegaram (o conferente registra no celular):
   quais já deram entrada no ERP, quais estão paradas, o que falta
   guardar no drive e onde foi guardado. E as notas que entraram no
   ERP sem ninguém registrar a chegada.

   Depende de: comum.js, comum/recebimento.js.
   ═══════════════════════════════════════════════════════════════ */

const _rc = { recs:null, guardas:new Map(), erpIdx:new Map(), erpRows:[], erro:null, periodo:'30', q:'', carregado:0, carregando:null, aberto:null,
  f:{ de:'', ate:'', filial:'', transp:'', emit:'', arm:'', quem:'' } };
const RC_PERIODOS = [['7', '7 dias'], ['30', '30 dias'], ['90', '90 dias']];
const rcQuem = () => (typeof USUARIO !== 'undefined' && USUARIO?.nome) || (typeof QUEM !== 'undefined' && QUEM) || 'painel';
const rcIsoDias = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const rcTag = st => `<span class="tag t-${RC_STATUS[st].cls}">${esc(RC_STATUS[st].rot)}</span>`;
const rcQ = n => num(Math.round((Number(n) || 0) * 1000) / 1000);
const rcFil = f => typeof badgeFilial === 'function' ? badgeFilial(f) : esc(f || '');

/* ═══════════ CARGA ═══════════ */
async function carregarRecebimento(forcar = false) {
  // Já carregando: sem forçar, espera essa; forçando (acabou de gravar),
  // espera ela terminar e carrega de novo, senão vinha o dado de antes.
  if (_rc.carregando) { if (!forcar) return _rc.carregando; try { await _rc.carregando; } catch { /* segue */ } }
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

/* ═══════════ TELA ═══════════
   De cima para baixo, na ordem do trabalho:
   1. Aguardando entrada no ERP (a mais antiga primeiro)
   2. Para guardar (deu entrada, falta o drive)
   3. Entrou no ERP sem chegada (ninguém registrou)
   4. Histórico (guardadas e canceladas, no período)
   Os filtros de cima valem para tudo; o período só para o histórico
   e para os tempos. */
function rcSet(campo, v) {
  _rc[campo] = v;
  if (campo === 'periodo') { _rc.f.de = ''; _rc.f.ate = ''; }
  renderRecebimento();
}
function rcFiltro(campo, v) { _rc.f[campo] = v; renderRecebimento(); }
function rcLimpar() { _rc.f = { de:'', ate:'', filial:'', transp:'', emit:'', arm:'', quem:'' }; _rc.q = ''; renderRecebimento(); }
const rcTemFiltro = () => ['filial', 'transp', 'emit', 'arm', 'quem'].some(k => _rc.f[k]) || !!_rc.q;
const rcSel = (campo, rot, ops) => `<label class="rc-sel"><span>${rot}</span><select onchange="rcFiltro('${campo}', this.value)"><option value="">Todos</option>${ops.map(([v, t]) => `<option value="${esc(v)}" ${_rc.f[campo] === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
const rcIr = id => { rcAbrirSecao(id, true); const el = $('rc-s-' + id); if (el) el.scrollIntoView({ behavior:'smooth', block:'start' }); };
const rcHorasDesde = iso => iso ? Math.max(0, (Date.now() - new Date(iso)) / 3600e3) : null;
// "Sem chegada" olha 30 dias para trás (nunca antes de o recebimento começar).
const rcSemDesde = () => [RC_INICIO, rcIsoDias(30)].sort().pop();
const rcStop = 'onclick="event.stopPropagation()"';

function renderRecebimento() {
  const corpo = $('rc-corpo');
  if (!_rc.erro && _rc.recs) rcBadge(rcLinhas().filter(x => x.parada).length);
  if (!corpo) return;
  if (_rc.erro) {
    const semTabela = /recebimento_|relation|schema cache|PGRST2/i.test(String(_rc.erro.message || _rc.erro.code || ''));
    corpo.innerHTML = `<div class="aviso a-warn"><span class="aviso-ico">!</span><div><b>${semTabela ? 'O recebimento ainda não está no banco' : 'Não deu para carregar'}</b>
      ${semTabela ? 'Rode o <code>sql/migracao-recebimento.sql</code> no SQL Editor do Supabase (uma vez).' : esc(_rc.erro.message || _rc.erro)}</div></div>`;
    $('rc-kpis').innerHTML = ''; $('rc-ctrl').innerHTML = '';
    return;
  }
  if (!_rc.recs) return;
  const f = _rc.f;
  const livre = !!(f.de || f.ate);
  const desde = f.de || rcIsoDias(Number(_rc.periodo) - 1), ate = f.ate || rcIsoDias(0);
  const perTxt = livre ? `de ${rcDia(desde)} a ${rcDia(ate)}` : `últimos ${_rc.periodo} dias`;
  const todas = rcLinhas();
  const uniq = (fn, rot = v => v) => [...new Set(todas.map(fn).flat().filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'pt-BR')).map(v => [v, rot(v)]);

  // ── filtros (valem para todas as seções)
  $('rc-ctrl').innerHTML = `
    <input type="search" class="mv-busca" id="rc-busca" placeholder="Buscar NF, remetente, transportadora, placa, produto ou lote" value="${esc(_rc.q)}"
      oninput="_rc.q=this.value;clearTimeout(_rc.t);_rc.t=setTimeout(()=>{renderRecebimento();const e=$('rc-busca');if(e){e.focus();e.setSelectionRange(e.value.length,e.value.length);}},300)">
    <div class="rc-filtros">
      ${rcSel('filial', 'Filial', uniq(x => x.r.filial, v => filialCurta(v)))}
      ${rcSel('transp', 'Transportadora', uniq(x => x.r.transportadora))}
      ${rcSel('emit', 'Remetente', uniq(x => x.r.emitente))}
      ${rcSel('arm', 'Armazém', uniq(x => [...x.arms, normalizarArmazem(x.r.armazem || '')]))}
      ${rcSel('quem', 'Registrou', uniq(x => x.r.chegou_por))}
      ${rcTemFiltro() ? '<button class="btn btn-sm btn-ghost" onclick="rcLimpar()">Limpar filtros</button>' : ''}
    </div>`;
  const q = _rc.q.trim().toUpperCase();
  const busca = (...vs) => !q || vs.flat().some(v => String(v || '').toUpperCase().includes(q));
  const passa = x => (!f.filial || x.r.filial === f.filial) && (!f.transp || x.r.transportadora === f.transp) && (!f.emit || x.r.emitente === f.emit)
    && (!f.arm || x.arms.includes(f.arm) || normalizarArmazem(x.r.armazem || '') === f.arm) && (!f.quem || x.r.chegou_por === f.quem)
    && busca(x.r.nf, x.r.emitente, x.r.transportadora, x.r.placa, x.r.motorista, x.r.obs, x.itens.flatMap(i => [i.descricao, i.codigo, i.lote]));
  const vis = todas.filter(passa);
  const noPer = x => { const d = String(x.r.chegou_em).slice(0, 10); return d >= desde && d <= ate; };

  // ── as listas
  const aguard = vis.filter(x => x.st === 'erp').sort((a, b) => String(a.r.chegou_em).localeCompare(String(b.r.chegou_em)));
  const guardar = vis.filter(x => x.st === 'guardar').sort((a, b) => String(a.r.erp_visto_em || a.r.chegou_em).localeCompare(String(b.r.erp_visto_em || b.r.chegou_em)));
  const hist = vis.filter(x => ['guardada', 'cancelada'].includes(x.st) && noPer(x))
    .sort((a, b) => String(b.r.chegou_em).localeCompare(String(a.r.chegou_em)));
  const semTodas = (f.transp || f.emit || f.quem) ? [] : rcSemChegada(todas, rcSemDesde()).filter(x => (!f.filial || String(x.r.filial).trim() === f.filial)
    && (!f.arm || x.rs.some(r => normalizarArmazem(r.armazem) === f.arm)) && busca(rcNf(x.r.nf), x.r.cli_nome, x.rs.flatMap(r => [r.descricao, r.codigo, r.lote])));
  const fiscal = x => x.rs.every(r => RC_ARM_FISCAL.includes(normalizarArmazem(r.armazem)));
  const semCheg = semTodas.filter(x => !fiscal(x));  // armazém 96 (só fiscal) nem aparece
  const triang = vis.filter(x => x.st === 'triangulacao' && String(x.r.chegou_em).slice(0, 10) >= rcSemDesde());

  // ── números
  const paradas = aguard.filter(x => x.parada);
  const faltaGuardar = guardar.reduce((s, x) => s + Math.max(0, x.tot - x.guard), 0);
  const noPeriodo = vis.filter(x => noPer(x) && x.st !== 'cancelada');
  const medErp = rcMediana(noPeriodo.map(x => x.tempo.ateErp)), medGuard = rcMediana(noPeriodo.map(x => x.tempo.ateGuardar));
  const kpi = (id, rot, v, sub, cls = '') => `<button class="mv-cart rc-cart ${cls}" onclick="rcIr('${id}')"><span class="mv-cart-t">${rot}</span><b>${v}</b><small>${sub}</small></button>`;
  $('rc-kpis').innerHTML = `<div class="mv-carts rc-kpis">
    ${kpi('erp', 'Aguardando entrada no ERP', num(aguard.length), paradas.length ? `<span class="num-neg">${num(paradas.length)} parada(s) há mais de ${RC_HORAS_PARADA} h</span>`
      : aguard.length ? `a mais antiga chegou há ${rcHoras(rcHorasDesde(aguard[0].r.chegou_em))}` : 'nenhuma esperando', paradas.length ? 'rc-neg' : '')}
    ${kpi('guardar', 'Para guardar', num(guardar.length), guardar.length ? `${rcQ(faltaGuardar)} un. faltando no drive` : 'tudo guardado', guardar.length ? 'rc-info' : '')}
    ${kpi('semcheg', 'Entrou no ERP sem chegada', num(semCheg.length), semCheg.length ? 'ninguém registrou no celular' : 'nada pendente', semCheg.length ? 'rc-warn' : '')}
    ${kpi('hist', 'Guardadas', num(hist.filter(x => x.st === 'guardada').length), perTxt)}
    ${kpi('hist', 'Chegada → ERP', rcHoras(medErp), `mediana · ${perTxt}`)}
    ${kpi('hist', 'ERP → guardado', rcHoras(medGuard), `mediana · ${perTxt}`)}
  </div>`;

  // ── 1. aguardando o ERP
  const linAguard = x => {
    const h = rcHorasDesde(x.r.chegou_em);
    return `<tr class="rc-lin${x.parada ? ' rc-parada' : ''}" onclick="rcAbrir(${x.r.id})">
      <td><span class="rc-espera${x.parada ? ' neg' : ''}">${rcHoras(h)}</span><div class="sub mono">${rcHora(x.r.chegou_em)}</div></td>
      <td class="mono"><b>${esc(x.r.nf)}</b>${x.r.serie ? `<span class="sub"> / ${esc(x.r.serie)}</span>` : ''}<div class="sub">${rcFil(x.r.filial)}</div></td>
      <td><div class="mv-corta" title="${esc(x.r.emitente || '')}">${rcTipoTag(x.r)} ${esc(x.r.emitente || '—')}</div>${x.r.obs ? `<div class="sub mv-corta" title="${esc(x.r.obs)}">obs.: ${esc(x.r.obs)}</div>` : ''}</td>
      <td><div class="mv-corta">${esc(x.r.transportadora || '—')}</div><div class="sub mono">${esc([x.r.placa, x.r.motorista].filter(Boolean).join(' · '))}</div></td>
      <td class="mono">${esc(x.r.armazem || '—')}</td>
      <td>${esc(x.r.chegou_por || '—')}</td>
      <td class="rc-acoes" ${rcStop}><button class="btn btn-sm btn-ghost" onclick="rcEditar(${x.r.id})">Editar</button><button class="btn btn-sm btn-ghost rc-excluir" onclick="rcExcluir(${x.r.id})">Excluir</button></td></tr>`;
  };
  const s1 = rcSecao('erp', 'Aguardando entrada no ERP', aguard.length,
    `chegaram e a nota ainda não foi lançada · a mais antiga primeiro · parada = mais de ${RC_HORAS_PARADA} h`,
    aguard.length ? `<div class="tbl-wrap"><table class="tbl rc-tbl"><thead><tr><th>Esperando</th><th>NF</th><th>Remetente</th><th>Transportadora</th><th>Arm.</th><th>Registrou</th><th></th></tr></thead>
      <tbody>${aguard.map(linAguard).join('')}</tbody></table></div>` : rcVazio('Nenhuma nota esperando o ERP.'), paradas.length ? 'neg' : '',
    aguard.length ? `${paradas.length ? `<b class="num-neg">${num(paradas.length)} parada(s)</b> · ` : ''}a mais antiga há ${rcHoras(rcHorasDesde(aguard[0].r.chegou_em))}` : '');

  // ── 2. para guardar
  const linGuardar = x => {
    const pct = x.tot ? Math.min(100, Math.round(x.guard / x.tot * 100)) : 0;
    const prods = new Set(x.itens.map(i => i.codigo)).size, lotes = x.itens.length;
    const pav = x.itens.some(i => !i.drive);
    return `<tr class="rc-lin" onclick="rcAbrir(${x.r.id})">
      <td><span class="rc-espera">${rcHoras(rcHorasDesde(x.r.erp_visto_em || x.r.chegou_em))}</span><div class="sub">desde a entrada</div></td>
      <td class="mono"><b>${esc(x.r.nf)}</b><div class="sub">${rcFil(x.r.filial)}</div></td>
      <td><div class="mv-corta" title="${esc(x.r.emitente || '')}">${rcTipoTag(x.r)} ${esc(x.r.emitente || '—')}</div><div class="sub">${num(prods)} produto(s) · ${num(lotes)} lote(s)${pav ? ' · tem item para o pavilhão' : ''}</div></td>
      <td class="mono">${esc(x.arms.join(' · '))}${x.armDif ? `<div class="sub num-neg">indicado ${esc(x.r.armazem)}</div>` : ''}</td>
      <td class="rc-prog-td"><div class="rc-prog"><i style="width:${pct}%"></i></div><div class="sub">${rcQ(x.guard)} de ${rcQ(x.tot)} · ${pct}%</div></td>
      <td><div class="sub">chegou ${rcHora(x.r.chegou_em)}</div><div class="sub">ERP em ${rcHoras(x.tempo.ateErp)}</div></td>
      <td class="rc-acoes" ${rcStop}><button class="btn btn-sm btn-ghost" onclick="rcJaSaiu(${x.r.id})" title="Entrou e já foi direto para a expedição: fecha o que falta sem guardar no drive">Já saiu p/ expedição</button></td></tr>`;
  };
  const s2 = rcSecao('guardar', 'Para guardar', guardar.length, 'deu entrada no ERP e falta guardar no drive (o celular guarda em Receber → Guardar) · a que entrou primeiro no topo',
    guardar.length ? `<div class="tbl-wrap"><table class="tbl rc-tbl"><thead><tr><th>Esperando</th><th>NF</th><th>Remetente</th><th>Arm. ERP</th><th>Guardado</th><th>Tempos</th><th></th></tr></thead>
      <tbody>${guardar.map(linGuardar).join('')}</tbody></table></div>` : rcVazio('Nada para guardar.'), guardar.length ? 'info' : '',
    guardar.length ? `${rcQ(faltaGuardar)} un. faltando` : '');

  // ── 3. entrou no ERP sem chegada
  const s3 = rcSecao('semcheg', 'Entrou no ERP sem registro de chegada', semCheg.length,
    `nota de entrada de PA e ME lançada desde ${rcDia(rcSemDesde())} que ninguém registrou no celular${(f.transp || f.emit || f.quem) ? ' · escondida com filtro de transportadora, remetente ou quem registrou' : ''}`,
    (semCheg.length ? rcTabSemChegada(semCheg) : rcVazio('Nenhuma: toda nota de entrada tem a chegada registrada.'))
    + (triang.length ? `<details class="rc-fiscal"><summary>${num(triang.length)} nota(s) marcada(s) como triangulação — fora do recebimento</summary>
        <div class="tbl-wrap"><table class="tbl rc-tbl"><thead><tr><th>NF</th><th>Remetente</th><th>Arm.</th><th>Marcou</th><th></th></tr></thead><tbody>${triang.map(x => `<tr>
        <td class="mono"><b>${esc(x.r.nf)}</b><div class="sub">${esc(filialCurta(x.r.filial))}</div></td><td>${esc(x.r.emitente || '—')}</td><td class="mono">${esc(x.r.armazem || '—')}</td>
        <td>${esc(x.r.chegou_por || '—')}<div class="sub">${rcHora(x.r.chegou_em)}</div></td>
        <td class="rc-acoes"><button class="btn btn-sm btn-ghost" onclick="rcDesfazerTriang(${x.r.id})">Desfazer</button></td></tr>`).join('')}</tbody></table></div></details>` : '')
    ,
    semCheg.length ? 'warn' : '');

  // ── 4. histórico
  const p = fatiar('rc-lista', hist, q + desde + ate + JSON.stringify(f) + hist.length);
  const ctrlHist = `<div class="rc-hist-ctrl"><div class="seg">${RC_PERIODOS.map(([v, t]) => `<button class="${!livre && _rc.periodo === v ? 'active' : ''}" onclick="rcSet('periodo','${v}')">${t}</button>`).join('')}</div>
    <div class="an-intervalo${livre ? ' on' : ''}" role="group" aria-label="Período de … até …">
      <label>De <input type="date" class="bo-data" value="${desde}" max="${rcIsoDias(0)}" onchange="rcFiltro('de', this.value)"></label>
      <label>até <input type="date" class="bo-data" value="${ate}" max="${rcIsoDias(0)}" onchange="rcFiltro('ate', this.value)"></label></div></div>`;
  const s4 = rcSecao('hist', 'Histórico', hist.length, `notas guardadas e canceladas que chegaram no período (${perTxt})`,
    `<div class="rc-hist-barra">${ctrlHist}</div><div class="tbl-wrap"><table class="tbl rc-tbl"><thead><tr><th>Chegada</th><th>NF</th><th>Remetente</th><th>Transportadora</th><th class="num">Até o ERP</th><th class="num">Até guardar</th><th class="num">Total</th><th>Onde guardou</th><th>Situação</th></tr></thead>
      <tbody>${p.itens.map(x => {
        const vagas = [...new Set(x.itens.flatMap(i => i.guardas.map(g => g.posicao)))];
        return `<tr class="rc-lin${x.st === 'cancelada' ? ' rc-canc' : ''}" onclick="rcAbrir(${x.r.id})">
        <td class="mono">${rcHora(x.r.chegou_em)}<div class="sub">${esc(x.r.chegou_por || '')}</div></td>
        <td class="mono"><b>${esc(x.r.nf)}</b><div class="sub">${rcFil(x.r.filial)}</div></td>
        <td><div class="mv-corta" title="${esc(x.r.emitente || '')}">${rcTipoTag(x.r)} ${esc(x.r.emitente || '—')}</div></td>
        <td><div class="mv-corta">${esc(x.r.transportadora || '—')}</div><div class="sub mono">${esc(x.r.placa || '')}</div></td>
        <td class="num">${rcHoras(x.tempo.ateErp)}</td><td class="num">${rcHoras(x.tempo.ateGuardar)}</td><td class="num"><b>${rcHoras(x.tempo.total)}</b></td>
        <td class="mono"><div class="mv-corta" title="${esc(vagas.join(' '))}">${esc(vagas.slice(0, 3).join(' · ') || (x.st === 'guardada' ? 'pavilhão' : '—'))}${vagas.length > 3 ? ` +${vagas.length - 3}` : ''}</div></td>
        <td>${rcTag(x.st)}</td></tr>`;
      }).join('') || `<tr><td colspan="9" class="num-zero">${_rc.recs.length ? 'Nenhuma nota guardada ou cancelada no período.' : 'Nenhuma nota ainda. O conferente registra a chegada no celular (Receber).'}</td></tr>`}</tbody></table></div>
    ${barraPag('rc-lista', p, 'nota(s)')}`, '', perTxt);

  corpo.innerHTML = s1 + s2 + s3 + s4;

  // Excel: tudo o que está na tela, com a seção.
  const lin = (sec, x) => ({ Secao:sec, Tipo:RC_TIPOS[x.r.tipo_nota]?.tag || 'Normal', Chegada:rcHora(x.r.chegou_em), Registrou:x.r.chegou_por || '', NF:x.r.nf, Serie:x.r.serie, Filial:x.r.filial, Remetente:x.r.emitente,
    Transportadora:x.r.transportadora, Placa:x.r.placa, Motorista:x.r.motorista, 'Armazém indicado':x.r.armazem,
    'Entrada no ERP':x.erp.length ? 'sim' : 'não', 'Armazém ERP':x.arms.join(' '), 'Lançado por':[...new Set(x.erp.map(e => e.usuario).filter(Boolean))].join(', '),
    Guardado:x.tot ? `${rcQ(x.guard)} de ${rcQ(x.tot)}` : '', Vagas:x.itens.flatMap(i => i.guardas.map(g => g.posicao)).join(' '), Situacao:RC_STATUS[x.st].rot,
    'Esperando (h)':x.st === 'erp' ? Math.round(rcHorasDesde(x.r.chegou_em) * 10) / 10 : '',
    'Até o ERP (h)':x.tempo.ateErp === null ? '' : Math.round(x.tempo.ateErp * 10) / 10,
    'Até guardar (h)':x.tempo.ateGuardar === null ? '' : Math.round(x.tempo.ateGuardar * 10) / 10, 'Total (h)':x.tempo.total === null ? '' : Math.round(x.tempo.total * 10) / 10, Obs:x.r.obs || '' });
  _rc.export = () => [...aguard.map(x => lin('Aguardando ERP', x)), ...guardar.map(x => lin('Para guardar', x)),
    ...semCheg.map(x => ({ Secao:'Sem chegada', Chegada:'', NF:rcNf(x.r.nf), Serie:x.r.serie, Filial:x.r.filial, Remetente:x.r.cli_nome, 'Entrada no ERP':'sim',
      'Armazém ERP':[...new Set(x.rs.map(r => normalizarArmazem(r.armazem)))].join(' '), 'Lançado por':x.r.usuario || '', Situacao:'Sem registro de chegada' })),
    ...hist.map(x => lin('Histórico', x))];
}

/* Cada seção é uma caixa que abre e fecha (lembra quais ficaram abertas). */
function rcAbertas() {
  if (!_rc.abertas) { try { _rc.abertas = new Set(JSON.parse(localStorage.getItem('rc-abertas') || '[]')); } catch { _rc.abertas = new Set(); } }
  return _rc.abertas;
}
function rcAbrirSecao(id, abrir) {
  const ab = rcAbertas(), el = $('rc-s-' + id);
  if (abrir === undefined) abrir = !ab.has(id);
  abrir ? ab.add(id) : ab.delete(id);
  try { localStorage.setItem('rc-abertas', JSON.stringify([...ab])); } catch { /* sem armazenamento */ }
  if (el) { el.classList.toggle('aberta', abrir); el.querySelector('.rc-cab')?.setAttribute('aria-expanded', abrir); }
}
function rcSecao(id, tit, n, nota, corpo, cls = '', resumo = '') {
  const ab = rcAbertas().has(id);
  return `<div class="panel rc-secao ${cls ? 'rc-s-' + cls : ''}${ab ? ' aberta' : ''}" id="rc-s-${id}">
    <button type="button" class="panel-head rc-cab" aria-expanded="${ab}" aria-controls="rc-b-${id}" onclick="rcAbrirSecao('${id}')">
      <span class="rc-seta" aria-hidden="true"></span>
      <div class="rc-cab-txt"><div class="section-title">${tit} <span class="rc-n">${num(n)}</span></div><div class="section-note">${nota}</div></div>
      ${resumo ? `<div class="rc-resumo">${resumo}</div>` : ''}</button>
    <div class="rc-sec-corpo" id="rc-b-${id}">${corpo}</div></div>`;
}
const rcVazio = t => `<div class="rc-vazio">${t}</div>`;

function rcTabSemChegada(ls, comBotao = true) {
  return `<div class="tbl-wrap"><table class="tbl rc-tbl"><thead><tr><th>NF</th><th>Remetente</th><th>Itens</th><th>Arm.</th><th>Lançado por</th>${comBotao ? '<th></th>' : ''}</tr></thead>
    <tbody>${ls.map(x => `<tr><td class="mono"><b>${esc(rcNf(x.r.nf))}</b><div class="sub">NF de ${rcDia(x.r.emissao)} · ${esc(filialCurta(x.r.filial))}</div></td>
      <td><div class="mv-corta">${esc(x.r.cli_nome || '—')}${x.r.cli_uf ? ` <span class="sub">${esc(x.r.cli_uf)}</span>` : ''}</div><div class="sub">${esc(x.r.tes_desc || '')}</div></td>
      <td>${x.rs.map(r => `<div class="mv-corta">${esc(r.descricao || r.codigo)} <span class="sub mono">${esc(r.lote || '')} · ${rcQ(r.quantidade)} ${esc(rcUn(r.um))}</span></div>`).join('')}</td>
      <td class="mono">${esc([...new Set(x.rs.map(r => normalizarArmazem(r.armazem)))].join(' · '))}</td><td>${esc(x.r.usuario || x.r.usuario_import || '—')}</td>
      ${comBotao ? `<td class="rc-acoes"><button class="btn btn-sm btn-ghost" onclick="rcTriangular('${esc(String(x.r.filial || '').trim())}','${esc(rcNf(x.r.nf))}')" title="Nota só fiscal: a mercadoria não chega. Sai do recebimento.">É triangulação</button>
        <button class="btn btn-sm" onclick='rcNovaChegada(${JSON.stringify({ nf:rcNf(x.r.nf), serie:x.r.serie || '', filial:String(x.r.filial || '').trim(), armazem:normalizarArmazem(x.rs[0].armazem),
          emitente:x.r.cli_nome || '' }).replace(/'/g, '&#39;')})'>Registrar chegada</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}

/* Triangulação: nota só fiscal (a mercadoria não chega). Fica gravada
   como uma "chegada" do tipo triangulação, que tira a nota de todas as
   listas do recebimento. Desfaz apagando a marca. */
async function rcTriangular(filial, nf) {
  const g = rcSemChegada(rcLinhas(), rcSemDesde()).find(x => String(x.r.filial || '').trim() === filial && rcNf(x.r.nf) === nf);
  if (!g || !confirm(`Marcar a NF ${nf} (${g.r.cli_nome || ''}) como triangulação?\n\nEla sai do recebimento: ninguém precisa registrar chegada nem guardar.`)) return;
  const agora = new Date().toISOString();
  const { error } = await sb.from('recebimento_nf').insert({ filial, nf, serie:g.r.serie || null, emitente:g.r.cli_nome || null, tipo_nota:'triangulacao',
    armazem:normalizarArmazem(g.rs[0].armazem) || null, chegou_em:agora, chegou_por:rcQuem(), erp_visto_em:agora, obs:'Marcada como triangulação no painel' });
  if (error) { toast('Não deu para marcar: ' + error.message, 'err', 6000); return; }
  toast(`NF ${nf} marcada como triangulação.`, 'ok');
  carregarRecebimento(true);
}
async function rcDesfazerTriang(id) {
  const r = (_rc.recs || []).find(x => x.id === id);
  if (!r || !confirm(`Desfazer a triangulação da NF ${r.nf}? Ela volta para "Entrou no ERP sem chegada".`)) return;
  const { error } = await sb.from('recebimento_nf').delete().eq('id', id).eq('tipo_nota', 'triangulacao');
  if (error) { toast('Não deu para desfazer: ' + error.message, 'err', 6000); return; }
  toast(`NF ${r.nf} voltou para o recebimento.`, 'ok');
  carregarRecebimento(true);
}

/* ═══════════ DETALHE DA NOTA ═══════════ */
function rcAbrir(id) {
  const x = rcLinhas().find(l => String(l.r.id) === String(id));
  if (!x) return;
  _rc.aberto = x.r.id;
  const r = x.r;
  const info = (rot, v) => v ? `<div class="rc-inf"><span>${rot}</span><b>${v}</b></div>` : '';
  $('rc-m-tit').innerHTML = `NF ${esc(r.nf)}${r.serie ? ` / ${esc(r.serie)}` : ''} · ${esc(r.emitente || 'remetente não informado')} ${rcTipoTag(r)} ${rcTag(x.st)}`;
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
      <td class="num">${rcQ(i.guardado)}${i.falta > 0.001 ? `<div class="sub num-neg">falta ${rcQ(i.falta)}${i.drive ? '' : ' (pavilhão)'}</div>
        ${!r.cancelado ? `<button class="btn btn-sm btn-ghost rc-mini" onclick="rcJaSaiu(${r.id}, '${esc(i.k)}')">já saiu</button>` : ''}` : ''}</td>
      <td>${i.guardas.length ? i.guardas.map(g => `<span class="mono">${esc(g.posicao)}</span> <span class="sub">${rcQ(g.quantidade)} · ${esc(g.feito_por || '')} · ${rcHora(g.created_at)}</span>`).join('<br>') : '<span class="num-zero">—</span>'}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="hj-vazio">A nota ainda não deu entrada no ERP. Os itens aparecem aqui quando o robô das movimentações trouxer a nota lançada.</div>`}`;
  $('rc-m-pe').innerHTML = `<button class="btn btn-ghost btn-sm rc-excluir" onclick="rcExcluir(${r.id})">Excluir NF</button>
    ${x.st === 'guardar' ? `<button class="btn btn-sm" onclick="rcJaSaiu(${r.id})">Já saiu p/ expedição</button>` : ''}
    ${!r.cancelado ? `<button class="btn btn-ghost btn-sm" onclick="rcCancelar(${r.id})">Cancelar este recebimento</button>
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
// Entrou e já saiu (foi direto para a expedição): fecha o que falta da nota
// (ou só de um item, k) sem guardar no drive. Fica como guarda na posição
// EXPEDIÇÃO; não mexe no mapa.
async function rcJaSaiu(id, k = null) {
  const x = rcLinhas().find(l => l.r.id === id);
  const its = (x?.itens || []).filter(i => i.falta > 0.001 && (!k || i.k === k));
  if (!its.length) { toast('Nada faltando nessa nota.', 'warn'); return; }
  const txt = its.map(i => `• ${i.descricao || i.codigo} · lote ${i.lote || '—'}: ${rcQ(i.falta)} ${i.un || ''}`).join('\n');
  if (!confirm(`NF ${x.r.nf}: marcar como já saiu para a expedição?\n\n${txt}\n\nNão vai para o drive; a nota fica concluída.`)) return;
  const agora = new Date().toISOString();
  const { error } = await sb.from('recebimento_guarda').insert(its.map(i => ({ rec_id:id, codigo:i.codigo, produto_nome:i.descricao || null, lote:i.lote || null,
    armazem:i.armazem, quantidade:Math.round(i.falta * 1000) / 1000, posicao:RC_EXPEDICAO, feito_por:rcQuem(), created_at:agora })));
  if (error) { toast('Não deu para marcar: ' + error.message, 'err', 6000); return; }
  toast(`NF ${x.r.nf}: ${its.length === 1 ? 'item marcado' : `${its.length} itens marcados`} como já saiu para a expedição.`, 'ok');
  await carregarRecebimento(true);
  if (_rc.aberto === id) rcAbrir(id);
}
// Excluir de vez (lançou errado, em duplicidade…). Com item já guardado no
// drive não exclui: a vaga já foi ocupada no mapa; aí é cancelar.
async function rcExcluir(id) {
  const x = (_rc.recs || []).find(r => r.id === id);
  if (!x) return;
  const g = (_rc.guardas.get(id) || []).filter(g => !rcSemVaga(g.posicao));
  if (g.length) { toast(`A NF ${x.nf} já tem item guardado no drive (${g.map(v => v.posicao).slice(0, 3).join(', ')}). Use "Cancelar este recebimento".`, 'err', 7000); return; }
  if (!confirm(`Excluir a NF ${x.nf} (${x.emitente || 'sem remetente'}) do recebimento?\n\nSome de todas as listas e não dá para desfazer.`)) return;
  const { error } = await sb.from('recebimento_nf').delete().eq('id', id);
  if (error) { toast('Não deu para excluir: ' + error.message, 'err', 6000); return; }
  toast(`NF ${x.nf} excluída do recebimento.`, 'ok');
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
  const tipo = RC_TIPOS[pre.tipo_nota] ? pre.tipo_nota : 'normal';
  const cliente = tipo !== 'normal' || (!!pre.emitente && !doGrupo);
  $('rc-m-tit').innerHTML = editId ? `Editar chegada da NF ${esc(pre.nf)}` : 'Registrar chegada de nota';
  $('rc-m-sub').innerHTML = editId ? `Registrada por ${esc(pre.chegou_por || '—')} em ${rcHora(pre.chegou_em)}. Quem corrige fica gravado com o seu nome.`
    : 'Só notas de PA e ME. Quem registra fica gravado com o seu nome.';
  $('rc-m-corpo').innerHTML = `<div class="rc-form">
    <label>Número da NF *<input type="text" id="rc-c-nf" inputmode="numeric" autocomplete="off" value="${esc(pre.nf || '')}"></label>
    <label><span>Série <span class="opt">(opcional)</span></span><input type="text" id="rc-c-serie" value="${esc(pre.serie || '')}"></label>
    <label>Filial que recebe *<select id="rc-c-fil"><option value="">Escolha…</option>${filiais}</select></label>
    <label>Chegou em *<input type="datetime-local" id="rc-c-quando" value="${local}" max="${max}"></label>
    <label class="rc-full">Tipo de nota *
      <select id="rc-c-tipo" onchange="rcAjustaTipo()">${Object.entries(RC_TIPOS).map(([v, t]) => `<option value="${v}" ${tipo === v ? 'selected' : ''}>${esc(t.rot)}</option>`).join('')}</select></label>
    <label class="rc-full" id="rc-c-remlab" ${tipo !== 'normal' ? 'hidden' : ''}>Remetente (quem mandou) *
      <select id="rc-c-rem" onchange="rcAjustaTipo()">
        <option value="">Escolha…</option>
        ${RC_REMETENTES.map(([g, ls]) => `<optgroup label="${esc(g)}">${ls.map(n => `<option ${pre.emitente === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</optgroup>`).join('')}
        <option value="__cliente" ${tipo === 'normal' && cliente ? 'selected' : ''}>Cliente (digitar o nome)</option>
      </select></label>
    <label class="rc-full" id="rc-c-cli" ${cliente ? '' : 'hidden'}><span id="rc-c-clirot">${esc(RC_TIPOS[tipo].cliente || 'Nome do cliente')} *</span><input type="text" id="rc-c-emit" list="rc-dl-cli" autocomplete="off" value="${esc(cliente ? pre.emitente : '')}" placeholder="escolha ou digite um novo" style="text-transform:uppercase">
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
// Recusa / devolução: o remetente é o cliente (digitado).
function rcAjustaTipo() {
  const tipo = $('rc-c-tipo').value, t = RC_TIPOS[tipo];
  $('rc-c-remlab').hidden = tipo !== 'normal';
  $('rc-c-cli').hidden = tipo === 'normal' && $('rc-c-rem').value !== '__cliente';
  $('rc-c-clirot').textContent = (t.cliente || 'Nome do cliente') + ' *';
}
async function rcSalvarChegada() {
  const nf = rcNf($('rc-c-nf').value);
  const filial = $('rc-c-fil').value;
  const tipo = $('rc-c-tipo').value || 'normal';
  const rem = tipo === 'normal' ? $('rc-c-rem').value : '__cliente';
  const emit = rem === '__cliente' ? rcNomeCad($('rc-c-emit').value) : rem;
  const transp = rcNomeCad($('rc-c-transp').value);
  const quando = $('rc-c-quando').value ? new Date($('rc-c-quando').value) : null;
  if (!nf) { toast('Digite o número da NF.', 'err'); $('rc-c-nf').focus(); return; }
  if (!filial) { toast('Escolha a filial que recebe.', 'err'); return; }
  if (!emit) { toast(tipo !== 'normal' ? `Digite o ${RC_TIPOS[tipo].cliente.toLowerCase()}.` : rem === '__cliente' ? 'Digite o nome do cliente.' : 'Escolha o remetente.', 'err'); $('rc-c-emit')?.focus(); return; }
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
    const dados = { filial, nf, serie:$('rc-c-serie').value.trim() || null, emitente:emit, tipo_nota:tipo,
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
