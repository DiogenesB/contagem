/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · RECEBIMENTO (app do operador)

   O conferente:
     1. registra a chegada da nota (NF, filial, remetente,
        transportadora, placa, armazém)
     2. depois que a nota dá entrada no ERP, guarda cada lote numa
        vaga: os itens (produto, lote, quantidade, armazém) vêm da
        nota lançada, e a tela mostra onde o lote já está e as vagas
        livres das linhas do armazém

   Depende de: comum.js, comum/recebimento.js, mobile.html (OPERADOR).
   ═══════════════════════════════════════════════════════════════ */

const _ro = { recs:[], guardas:new Map(), erpIdx:new Map(), aba:'guardar', carregado:0, erro:null, ocup:null, guardando:null };
const roQuem = () => (typeof OPERADOR !== 'undefined' && OPERADOR) || (typeof QUEM !== 'undefined' && QUEM) || 'operador';
const roIso = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const roQ = n => Number(Math.round((Number(n) || 0) * 1000) / 1000).toLocaleString('pt-BR');
const roNum = v => { const s = String(v ?? '').trim(); if (!s) return null; const n = Number(s.replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const roFil = f => typeof seloFilial === 'function' && seloFilial(f) ? seloFilial(f) : `<span class="pill pill-pos">${esc(typeof filialCurta === 'function' ? filialCurta(f) : f || '')}</span>`;

/* ═══════════ CARGA ═══════════ */
async function carregarRecebimentoOp() {
  const el = $('ro-lista');
  if (!_ro.carregado && el) el.innerHTML = '<div class="empty"><div class="empty-icon">⏳</div><div class="empty-txt">Carregando…</div></div>';
  try {
    const recs = (await buscarTudo(() => sb.from('recebimento_nf').select('*').eq('cancelado', false).gte('chegou_em', roIso(90)))).filter(r => !rcTriang(r));
    const ids = recs.map(r => r.id);
    const guardas = [];
    for (let i = 0; i < ids.length; i += 150)
      guardas.push(...await buscarTudo(() => sb.from('recebimento_guarda').select('*').in('rec_id', ids.slice(i, i + 150))));
    const maisVelha = recs.reduce((m, r) => { const d = String(r.chegou_em || '').slice(0, 10); return d && d < m ? d : m; }, roIso(30));
    const d0 = new Date(maisVelha + 'T12:00'); d0.setDate(d0.getDate() - 15);
    const erp = await buscarTudo(() => sb.from('erp_mov').select('id, tipo_mov, filial, nf, codigo, descricao, lote, quantidade, um, armazem, emissao, cli_cod, cli_nome, dt_validade')
      .eq('tipo_mov', 'Entrada').gte('emissao', d0.toISOString().slice(0, 10)));
    _ro.recs = recs;
    _ro.guardas = new Map();
    for (const g of guardas) (_ro.guardas.get(g.rec_id) || _ro.guardas.set(g.rec_id, []).get(g.rec_id)).push(g);
    _ro.erpIdx = rcIndexarErp(erp);
    _ro.erro = null;
    _ro.carregado = Date.now();
  } catch (e) { _ro.erro = e; }
  renderRecebimentoOp();
}

function roLinhas() {
  return _ro.recs.map(r => {
    const itens = rcItens(rcErpDaNota(r, _ro.erpIdx), _ro.guardas.get(r.id) || []);
    return { r, itens, st:rcStatus(r, itens) };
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
    guardar: ls.filter(x => x.st === 'guardar'),
    erp:     ls.filter(x => x.st === 'erp'),
    hoje:    ls.filter(x => String(x.r.chegou_em || '').slice(0, 10) === hoje),
  };
  const rot = { guardar:'Guardar', erp:'Esperando o ERP', hoje:'Hoje' };
  $('ro-abas').innerHTML = Object.keys(rot).map(k => `<button class="${_ro.aba === k ? 'active' : ''}" onclick="roAba('${k}')">${rot[k]}${grupos[k].length ? ` <span class="ro-n">${grupos[k].length}</span>` : ''}</button>`).join('');
  const lista = grupos[_ro.aba].sort((a, b) => String(b.r.chegou_em).localeCompare(String(a.r.chegou_em)));
  const vazio = { guardar:'Nada para guardar. A nota aparece aqui quando der entrada no ERP.', erp:'Nenhuma nota esperando o lançamento.', hoje:'Nenhuma nota chegou hoje.' };
  if (!lista.length) { el.innerHTML = `<div class="empty"><div class="empty-icon">✓</div><div class="empty-txt">${vazio[_ro.aba]}</div></div>`; return; }
  el.innerHTML = lista.map(x => x.st === 'guardar' && _ro.aba !== 'hoje' ? roCardGuardar(x) : roCardNota(x)).join('');
}
function roCardNota(x) {
  const r = x.r, st = RC_STATUS[x.st];
  const parada = rcParada(r, x.itens);
  return `<article class="ro-item st-${parada ? 'neg' : st.cls}">
    <div class="li-top"><div class="li-body">
      <div class="li-nome">NF ${esc(r.nf)}${r.serie ? '/' + esc(r.serie) : ''} · ${esc(r.emitente || '—')} ${rcTipoTag(r)}</div>
      <div class="li-meta">${esc(r.transportadora || 'transportadora não informada')}${r.placa ? ' · ' + esc(r.placa) : ''}${r.armazem ? ' · arm. ' + esc(r.armazem) : ''}</div>
    </div><span class="pill ro-pill-${parada ? 'neg' : st.cls}">${esc(parada ? 'Parada no ERP' : st.rot)}</span></div>
    <div class="ro-meta">${roFil(r.filial)} <span class="li-ts">chegou ${rcHora(r.chegou_em)}${r.chegou_por ? ' · ' + esc(r.chegou_por) : ''}</span></div>
    ${x.st === 'guardar' ? `<button class="btn btn-primary" onclick="roAba('guardar')">Guardar</button>` : ''}</article>`;
}
const roPills = i => i.guardas.filter(g => g.posicao !== RC_PAVILHAO).map(g =>
  ` · <span class="pill pill-pos">${g.posicao === RC_EXPEDICAO ? 'expedição ' + roQ(g.quantidade) : esc(g.posicao)}</span>`).join('');
function roCardGuardar(x) {
  return `<article class="ro-item st-info">
    <div class="li-top"><div class="li-body"><div class="li-nome">NF ${esc(x.r.nf)} · ${esc(x.r.emitente || '')} ${rcTipoTag(x.r)}</div>
      <div class="li-meta">deu entrada no ERP · ${roFil(x.r.filial)}</div></div></div>
    ${x.itens.map(i => `<div class="ro-gi ${i.falta > 0.001 ? '' : 'feito'}">
      <div class="li-body"><div class="ro-gi-n">${esc(i.descricao || i.codigo)}</div>
        <div class="li-meta">${esc(i.codigo)} · lote <b>${esc(i.lote || '—')}</b> · arm. <b>${esc(i.armazem || '—')}</b>${i.validade ? ' · val. ' + rcDia(i.validade) : ''}</div>
        <div class="li-meta">${i.falta > 0.001 ? `falta ${i.drive ? 'guardar' : 'levar ao pavilhão'} <b>${roQ(i.falta)} ${esc(i.un || '')}</b>`
          : i.guardas.every(g => g.posicao === RC_EXPEDICAO) ? 'saiu para a expedição' : i.drive ? 'guardado' : 'no pavilhão'}${roPills(i)}</div></div>
      ${i.falta > 0.001 ? `<div class="ro-gi-bts">${i.drive ? `<button class="btn btn-primary btn-sm" onclick="roGuardar(${x.r.id},'${esc(i.k)}')">Guardar</button>`
        : `<button class="btn btn-primary btn-sm" onclick="roPavilhao(${x.r.id},'${esc(i.k)}')">Levar ao pavilhão</button>`}
        <button class="btn btn-ghost btn-sm" onclick="roPavilhao(${x.r.id},'${esc(i.k)}',true)">Já saiu</button></div>` : ''}</div>`).join('')}
  </article>`;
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
async function roChegada() {
  await rcCadastro();
  // Transportadoras e clientes: o cadastro (cresce sozinho) + o que já foi digitado.
  const opcoes = tipo => rcSugestoes(tipo, _ro.recs).map(v => `<option value="${esc(v)}">`).join('');
  const clientes = opcoes('cliente');
  const filiais = (typeof FILIAIS !== 'undefined' ? FILIAIS : []).map(f => `<option value="${f.codigos[0]}">${esc(f.nome)}</option>`).join('');
  roModal(`
    <div class="modal-title">Chegou uma nota</div>
    <div class="modal-sub">Só notas de PA e ME. Data, hora e o seu nome entram sozinhos.</div>
    <div class="ro-grid2">
      <div class="field"><label for="ro-c-nf">Número da NF *</label><input type="text" id="ro-c-nf" inputmode="numeric" autocomplete="off"></div>
      <div class="field"><label for="ro-c-serie">Série <span class="opt">(opcional)</span></label><input type="text" id="ro-c-serie" inputmode="numeric"></div>
    </div>
    <div class="field"><label for="ro-c-fil">Filial que recebe *</label><select id="ro-c-fil"><option value="">Escolha…</option>${filiais}</select></div>
    <div class="field"><label>Tipo de nota *</label>
      <div class="seg ro-tipo" id="ro-c-tipo" data-v="normal">${Object.entries(RC_TIPOS).map(([v, t]) => `<button type="button" class="${v === 'normal' ? 'active' : ''}" data-v="${v}" onclick="roTipo('${v}')">${v === 'normal' ? 'Normal' : esc(t.tag)}</button>`).join('')}</div></div>
    <div class="field" id="ro-c-remcampo"><label for="ro-c-rem">Remetente (quem mandou) *</label>
      <select id="ro-c-rem" onchange="const c=this.value==='__cliente';$('ro-c-cli').hidden=!c;if(c)setTimeout(()=>$('ro-c-emit').focus(),50)">
        <option value="">Escolha…</option>
        ${RC_REMETENTES.map(([g, ls]) => `<optgroup label="${esc(g)}">${ls.map(n => `<option>${esc(n)}</option>`).join('')}</optgroup>`).join('')}
        <option value="__cliente">Cliente (digitar o nome)</option>
      </select></div>
    <div class="field" id="ro-c-cli" hidden><label for="ro-c-emit" id="ro-c-clirot">Nome do cliente *</label><input type="text" id="ro-c-emit" class="inp-up" list="ro-dl-emit" autocomplete="off" placeholder="escolha ou digite um novo"><datalist id="ro-dl-emit">${clientes}</datalist></div>
    <div class="field"><label for="ro-c-transp">Transportadora</label><input type="text" id="ro-c-transp" class="inp-up" list="ro-dl-transp" autocomplete="off" placeholder="escolha ou digite uma nova"><datalist id="ro-dl-transp">${opcoes('transportadora')}</datalist></div>
    <div class="ro-grid2">
      <div class="field"><label for="ro-c-placa">Placa</label><input type="text" id="ro-c-placa" class="inp-up" autocomplete="off"></div>
      <div class="field"><label for="ro-c-mot">Motorista <span class="opt">(opcional)</span></label><input type="text" id="ro-c-mot" autocomplete="off"></div>
    </div>
    <div class="field"><label for="ro-c-arm">Armazém de destino</label><select id="ro-c-arm"><option value="">—</option>${RC_ARMAZENS.map(a => `<option>${a}</option>`).join('')}</select></div>
    <div class="field"><label for="ro-c-obs">Observação <span class="opt">(opcional)</span></label><input type="text" id="ro-c-obs" placeholder="ex.: lona rasgada, palete tombado"></div>
    <div class="modal-foot"><button class="btn btn-ghost narrow" onclick="roFecharModal()">Cancelar</button><button class="btn btn-primary" id="ro-c-ok" onclick="roSalvarChegada()">Registrar chegada</button></div>`);
  setTimeout(() => $('ro-c-nf')?.focus(), 80);
}
// Recusa / devolução: some o remetente, o cliente passa a ser o remetente.
function roTipo(v) {
  const box = $('ro-c-tipo'); box.dataset.v = v;
  box.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.v === v));
  $('ro-c-remcampo').hidden = v !== 'normal';
  $('ro-c-cli').hidden = v === 'normal' && $('ro-c-rem').value !== '__cliente';
  $('ro-c-clirot').textContent = (RC_TIPOS[v].cliente || 'Nome do cliente') + ' *';
  if (v !== 'normal') setTimeout(() => $('ro-c-emit').focus(), 50);
}
async function roSalvarChegada() {
  const nf = rcNf($('ro-c-nf').value);
  const filial = $('ro-c-fil').value;
  const tipo = $('ro-c-tipo')?.dataset.v || 'normal';
  const rem = tipo === 'normal' ? $('ro-c-rem').value : '__cliente';
  const emit = rem === '__cliente' ? rcNomeCad($('ro-c-emit').value) : rem;
  const transp = rcNomeCad($('ro-c-transp').value);
  if (!nf) { toast('Digite o número da NF.', 'err'); $('ro-c-nf').focus(); return; }
  if (!filial) { toast('Escolha a filial que recebe.', 'err'); return; }
  if (!emit) { toast(tipo !== 'normal' ? `Digite o ${RC_TIPOS[tipo].cliente.toLowerCase()}.` : rem === '__cliente' ? 'Digite o nome do cliente.' : 'Escolha o remetente.', 'err'); (rem === '__cliente' ? $('ro-c-emit') : $('ro-c-rem')).focus(); return; }
  $('ro-c-ok').disabled = true;
  try {
    // A mesma NF já chegou? Pode ser outro remetente com o mesmo número: pergunta.
    const { data, error:eB } = await sb.from('recebimento_nf').select('id, chegou_em, chegou_por, emitente').eq('filial', filial).eq('nf', nf).eq('cancelado', false);
    if (eB) throw eB;
    const ja = (data || [])[0];
    if (ja && !confirm(`A NF ${nf} já teve a chegada registrada em ${rcHora(ja.chegou_em)}${ja.chegou_por ? ' por ' + ja.chegou_por : ''} (${ja.emitente || ''}).\n\nÉ outra nota com o mesmo número (outro remetente)?`)) { $('ro-c-ok').disabled = false; return; }
    const agora = new Date().toISOString();
    const { error } = await sb.from('recebimento_nf').insert({ filial, nf, serie:$('ro-c-serie').value.trim() || null, emitente:emit, tipo_nota:tipo,
      transportadora:transp || null, placa:$('ro-c-placa').value.trim().toUpperCase() || null,
      motorista:$('ro-c-mot').value.trim() || null, armazem:$('ro-c-arm').value || null, obs:$('ro-c-obs').value.trim() || null,
      chegou_em:agora, chegou_por:roQuem(),
      // Já estava no ERP quando registrou: a hora da entrada não dá para saber, conta junto com a chegada.
      erp_visto_em:rcErpDaNota({ filial, nf, emitente:emit }, _ro.erpIdx).length ? agora : null });
    if (error) throw error;
    // Nome novo entra no cadastro para aparecer na lista da próxima vez.
    await rcCadastrar('transportadora', transp, roQuem());
    if (rem === '__cliente') await rcCadastrar('cliente', emit, roQuem());
    toast(`Chegada da NF ${nf} registrada. Quando der entrada no ERP, ela aparece em Guardar.`, 'ok', 5000);
    roFecharModal();
    _ro.aba = 'erp';
    carregarRecebimentoOp();
  } catch (e) {
    toast('Não deu para salvar: ' + (e.message || e), 'err', 6000);
    $('ro-c-ok').disabled = false;
  }
}

/* ═══════════ 2. GUARDAR ═══════════ */
async function roGuardar(recId, k) {
  const x = roLinhas().find(l => l.r.id === recId);
  const i = x?.itens.find(it => it.k === k);
  if (!i) return;
  const nome = (typeof produtoPorCodigo === 'function' && produtoPorCodigo(i.codigo)?.nome) || i.descricao || i.codigo;
  roModal('<div class="modal-title">Procurando vagas…</div><div class="empty"><div class="empty-icon">⏳</div></div>');
  try {
    const [ocup, regras] = await Promise.all([rcOcupacao(), rcRegrasLinhas()]);
    _ro.ocup = ocup; _ro.guardando = { recId, i, nome };
    const s = rcSugerir({ codigo:i.codigo, lote:i.lote, armazem:i.armazem }, ocup, regras);
    roModal(`
      <div class="modal-title">Guardar ${esc(nome)}</div>
      <div class="modal-sub">lote <b>${esc(i.lote || '—')}</b> · armazém <b>${esc(i.armazem || '—')}</b> · falta ${roQ(i.falta)} ${esc(i.un || '')}</div>
      <div class="ro-sec">Esse lote já está em</div>
      ${s.mesmo.length ? `<div class="ro-chips">${s.mesmo.map(m => `<span class="pill pill-pos">${esc(m.pos)} · ${roQ(m.qtd)}${m.arm && i.armazem && m.arm !== i.armazem ? ' · arm. ' + esc(m.arm) : ''}</span>`).join(' ')}</div>` : '<div class="li-meta">Esse lote ainda não está no drive.</div>'}
      <div class="ro-grid2" style="margin-top:12px">
        <div class="field"><label for="ro-g-pos">Vaga *</label><input type="text" id="ro-g-pos" class="inp-up" placeholder="B1-05-1-1" autocomplete="off"></div>
        <div class="field"><label for="ro-g-qtd">Quantidade *</label><input type="text" id="ro-g-qtd" inputmode="decimal" value="${String(Math.round(i.falta * 1000) / 1000).replace('.', ',')}"></div>
      </div>
      <div class="li-meta">Dá para guardar em várias vagas: guarde uma, o resto continua na lista.</div>
      <div class="modal-foot"><button class="btn btn-ghost narrow" onclick="roFecharModal()">Cancelar</button><button class="btn btn-primary" id="ro-g-ok" onclick="roSalvarGuarda()">Guardar aqui</button></div>`);
  } catch (e) {
    roModal(`<div class="modal-title">Não deu para ver as vagas</div><div class="modal-sub">${esc(e.message || e)}</div><div class="modal-foot"><button class="btn btn-ghost" onclick="roFecharModal()">Fechar</button></div>`);
  }
}
async function roSalvarGuarda() {
  const { recId, i, nome } = _ro.guardando || {};
  if (!i) return;
  const pos = $('ro-g-pos').value.trim().toUpperCase();
  const qtd = roNum($('ro-g-qtd').value);
  if (!TODAS_POSICOES.includes(pos)) { toast(`A vaga ${pos || '(vazia)'} não existe no mapa.`, 'err'); $('ro-g-pos').focus(); return; }
  if (!qtd || Number.isNaN(qtd) || qtd <= 0) { toast('Quantidade inválida.', 'err'); return; }
  if (qtd > i.falta + 0.001 && !confirm(`${roQ(qtd)} é mais do que falta guardar (${roQ(i.falta)}). Guardar assim mesmo?`)) return;
  const ali = (_ro.ocup || []).filter(o => o.posicao === pos);
  // Mesmo produto + lote + armazém já na vaga: mesmo palete (soma) ou outro?
  const jaLa = mesmoItemNaVaga(ali, i.codigo, i.lote, i.armazem);
  let somar = false;
  if (jaLa) {
    const resp = await perguntarMesmoItem({ posicao:pos, existente:{ ...jaLa, produto_nome:jaLa.produto_nome || nome }, qtd, un:i.un || '' });
    if (!resp) return;
    somar = resp === 'somar';
  } else if (ali.length && !confirm(`A vaga ${pos} já tem ${ali.map(o => `${o.produto_nome || o.codigo} (lote ${o.lote || '—'})`).join(', ')}.\n\nGuardar junto?`)) return;
  $('ro-g-ok').disabled = true;
  const quem = roQuem(), agora = new Date().toISOString();
  const rec = _ro.recs.find(r => r.id === recId);
  try {
    if (typeof QUEM !== 'undefined' && !QUEM) QUEM = quem;
    const filial = (typeof codigoFilialDoProduto === 'function' && codigoFilialDoProduto(i.codigo)) || rec?.filial || null;
    // O palete entra no mapa como o mapa já grava (historico, ocupação ativa) e fica na trilha.
    if (somar) {
      const depois = (Number(jaLa.quantidade) || 0) + qtd;
      const { error:eS } = await sb.from(jaLa._tab || 'historico').update({ quantidade:depois, updated_at:agora }).eq('id', jaLa.id);
      if (eS) throw eS;
      await registrarAlteracao({ acao:'ajustou', posicao:pos, codigo:i.codigo, produto_nome:nome, lote:i.lote, armazem:i.armazem,
        qtd_antes:jaLa.quantidade, qtd_depois:depois, tabela_ref:jaLa._tab || 'historico', ref_id:jaLa.id, obs:`recebimento NF ${rec?.nf || ''} · somado ao mesmo palete`.trim() });
    } else {
      await inserirResiliente('historico', {
        codigo:i.codigo, produto_nome:nome, lote:i.lote || '', armazem:i.armazem, quantidade:qtd, filial,
        posicao:pos, ocupacao_ativa:true, confirmado:true, origem:'recebimento', tipo:'ocupacao', usuario:quem, feito_por:quem, created_at:agora,
      });
      await registrarAlteracao({ acao:'ocupou', posicao:pos, codigo:i.codigo, produto_nome:nome, lote:i.lote, armazem:i.armazem,
        qtd_antes:0, qtd_depois:qtd, tabela_ref:'historico', obs:`recebimento NF ${rec?.nf || ''}`.trim() });
    }
    const { error } = await sb.from('recebimento_guarda').insert({ rec_id:recId, codigo:i.codigo, produto_nome:nome, lote:i.lote || null,
      armazem:i.armazem, quantidade:qtd, posicao:pos, feito_por:quem, created_at:agora });
    if (error) throw error;
    toast(`${nome} guardado em ${pos}.`, 'ok');
    roFecharModal();
    carregarRecebimentoOp();
  } catch (e) {
    toast('Não deu para guardar: ' + (e.message || e), 'err', 6000);
    $('ro-g-ok').disabled = false;
  }
}

/* ═══════════ 3. ARMAZÉM FORA DO DRIVE (DE…) ═══════════
   Vai para o pavilhão sem vaga: só confirma a quantidade levada. Não mexe
   no mapa; fica no recebimento como guarda na posição RC_PAVILHAO. */
// saiu = true: entrou e já foi direto para a expedição (não guarda).
function roPavilhao(recId, k, saiu = false) {
  const x = roLinhas().find(l => l.r.id === recId);
  const i = x?.itens.find(it => it.k === k);
  if (!i) return;
  const nome = (typeof produtoPorCodigo === 'function' && produtoPorCodigo(i.codigo)?.nome) || i.descricao || i.codigo;
  _ro.guardando = { recId, i, nome, saiu };
  roModal(`
    <div class="modal-title">${saiu ? 'Já saiu para a expedição' : 'Levar ao pavilhão'}</div>
    <div class="modal-sub">${esc(nome)} · lote <b>${esc(i.lote || '—')}</b> · armazém <b>${esc(i.armazem)}</b></div>
    <div class="li-meta" style="margin:8px 0 12px">${saiu ? 'Entrou e já foi carregado, não vai para o drive. Confirme quanto saiu direto.'
      : `O armazém ${esc(i.armazem)} não é mapeado no drive: não precisa de vaga. Confirme só quanto levou para o pavilhão.`}</div>
    <div class="field"><label for="ro-p-qtd">Quantidade *</label><input type="text" id="ro-p-qtd" inputmode="decimal" value="${String(Math.round(i.falta * 1000) / 1000).replace('.', ',')}"></div>
    <div class="modal-foot"><button class="btn btn-ghost narrow" onclick="roFecharModal()">Cancelar</button><button class="btn btn-primary" id="ro-p-ok" onclick="roSalvarPavilhao()">${saiu ? 'Já saiu' : 'Levei ao pavilhão'}</button></div>`);
}
async function roSalvarPavilhao() {
  const { recId, i, nome, saiu } = _ro.guardando || {};
  if (!i) return;
  const qtd = roNum($('ro-p-qtd').value);
  if (!qtd || Number.isNaN(qtd) || qtd <= 0) { toast('Quantidade inválida.', 'err'); return; }
  if (qtd > i.falta + 0.001 && !confirm(`${roQ(qtd)} é mais do que falta (${roQ(i.falta)}). Confirmar assim mesmo?`)) return;
  $('ro-p-ok').disabled = true;
  try {
    const { error } = await sb.from('recebimento_guarda').insert({ rec_id:recId, codigo:i.codigo, produto_nome:nome, lote:i.lote || null,
      armazem:i.armazem, quantidade:qtd, posicao:saiu ? RC_EXPEDICAO : RC_PAVILHAO, feito_por:roQuem(), created_at:new Date().toISOString() });
    if (error) throw error;
    toast(saiu ? `${nome}: marcado como já saiu para a expedição.` : `${nome}: levado ao pavilhão.`, 'ok');
    roFecharModal();
    carregarRecebimentoOp();
  } catch (e) {
    toast('Não deu para salvar: ' + (e.message || e), 'err', 6000);
    $('ro-p-ok').disabled = false;
  }
}
