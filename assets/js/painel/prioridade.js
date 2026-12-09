/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · CONTAR PRIMEIRO (tela Validação)

   Ordena as linhas do saldo que ainda não foram contadas neste ciclo
   pelo risco de estarem erradas. Pontos:
     Curva A  (+3)  produto entre os que somam 80% das linhas de saída
                    do ERP nos últimos 90 dias (erp_mov)
     Curva B  (+1)  dos 80% aos 95%
     Divergiu no lote (+2 por vez, até +4) nas contagens validadas dos
                    últimos 12 meses (historico com saldo_sistema)
     Divergiu no produto, em outro lote (+1)
     Mexeu no ERP desde a última contagem do lote (+2) (erp_mov pelo lote)
     Sem contagem validada em 12 meses (+2)
   Só armazéns mapeados (drive-in). Calcula quando pede: lê 90 dias de
   movimentos e 12 meses de contagens.

   Depende de: comum.js, painel.html (_vLinhas, _vOcupacao, daFilial,
   fatiar, barraPag), saldo-mapeado.js (armMapeado), saldo-erp.js (saData).
   ═══════════════════════════════════════════════════════════════ */

const _pr = { dados:null, quando:0, carregando:null, erro:null, aberto:false, so:'pend' };

const prIso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const prDia = iso => iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—';

async function prCarregar(forcar = false) {
  if (_pr.carregando) return _pr.carregando;
  if (!forcar && _pr.dados && Date.now() - _pr.quando < 10 * 60e3) return _pr.dados;
  _pr.carregando = (async () => {
    const h = new Date();
    const d90 = new Date(h); d90.setDate(d90.getDate() - 90);
    const d365 = new Date(h); d365.setFullYear(d365.getFullYear() - 1);
    const [movs, conts] = await Promise.all([
      buscarTudo(() => sb.from('erp_mov').select('id, codigo, lote, tipo_mov, emissao').gte('emissao', prIso(d90))),
      buscarTudo(() => sb.from('historico').select('id, codigo, lote, armazem, divergencia, created_at')
        .not('saldo_sistema', 'is', null).gte('created_at', d365.toISOString())),
    ]);
    _pr.dados = { movs, conts };
    _pr.quando = Date.now();
    _pr.erro = null;
    return _pr.dados;
  })();
  try { return await _pr.carregando; }
  catch (e) { _pr.erro = e; throw e; }
  finally { _pr.carregando = null; }
}

/* Curva pelas linhas de saída: A = até 80% das linhas, B = até 95%. */
function prCurva(movs) {
  const n = new Map();
  for (const m of movs) if (m.tipo_mov === 'Saída') { const c = normalizarCodigo(m.codigo); n.set(c, (n.get(c) || 0) + 1); }
  const tot = [...n.values()].reduce((s, v) => s + v, 0) || 1;
  const curva = new Map();
  let acc = 0;
  for (const [c, v] of [...n].sort((a, b) => b[1] - a[1])) {
    curva.set(c, acc / tot < 0.8 ? 'A' : acc / tot < 0.95 ? 'B' : 'C');
    acc += v;
  }
  return { curva, linhas:n };
}

function prCalcular() {
  if (!_pr.dados || typeof _vLinhas === 'undefined' || !Array.isArray(_vLinhas)) return [];
  const { movs, conts } = _pr.dados;
  const { curva, linhas } = prCurva(movs);
  const kl = (c, l) => `${chave(normalizarCodigo(c))}|${chave(l)}`;

  // Contagens validadas: divergências e a última vez de cada lote.
  const divLote = new Map(), divProd = new Map(), ultima = new Map();
  for (const r of conts) {
    const k = kl(r.codigo, r.lote), c = normalizarCodigo(r.codigo);
    const quando = String(r.created_at || '').slice(0, 10);
    if (quando > (ultima.get(k) || '')) ultima.set(k, quando);
    if (Math.abs(Number(r.divergencia) || 0) > 0.001) {
      divLote.set(k, (divLote.get(k) || 0) + 1);
      (divProd.get(c) || divProd.set(c, new Set()).get(c)).add(chave(r.lote));
    }
  }
  // Último movimento do ERP de cada lote.
  const ultMov = new Map();
  for (const m of movs) {
    if (!m.lote) continue;
    const k = kl(m.codigo, m.lote), d = String(m.emissao).slice(0, 10);
    if (d > (ultMov.get(k) || '')) ultMov.set(k, d);
  }
  // Vagas de cada lote no mapa.
  const vagas = new Map();
  for (const o of (typeof _vOcupacao !== 'undefined' && _vOcupacao) || []) {
    const k = chaveLote(o.codigo, o.lote, o.armazem);
    (vagas.get(k) || vagas.set(k, []).get(k)).push(o.posicao);
  }

  const out = [];
  for (const l of _vLinhas) {
    if (l.extra || !(l.sistema > 0)) continue;
    if (typeof armMapeado === 'function' && !armMapeado(l.armazem)) continue;
    if (typeof daFilial === 'function' && !daFilial(l.filial)) continue;
    const pend = l.contado === null && !l.validado;
    if (_pr.so === 'pend' && !pend) continue;
    const c = normalizarCodigo(l.codigo), k = kl(l.codigo, l.lote);
    const motivos = [];
    let pts = 0;
    const cv = curva.get(c);
    if (cv === 'A') { pts += 3; motivos.push({ t:`Curva A · ${num(linhas.get(c))} saídas em 90 dias`, c:'t-warn' }); }
    else if (cv === 'B') { pts += 1; motivos.push({ t:'Curva B', c:'t-mute' }); }
    const dl = divLote.get(k) || 0;
    if (dl) { pts += Math.min(4, dl * 2); motivos.push({ t:`Divergiu ${dl}× neste lote`, c:'t-neg' }); }
    else if (divProd.get(c)?.size) { pts += 1; motivos.push({ t:'Divergiu em outro lote do produto', c:'t-alt' }); }
    const ult = ultima.get(k), mov = ultMov.get(k);
    if (!ult) { pts += 2; motivos.push({ t:'Sem contagem validada em 12 meses', c:'t-info' }); }
    else if (mov && mov > ult) { pts += 2; motivos.push({ t:`Mexeu no ERP em ${prDia(mov)}, contado em ${prDia(ult)}`, c:'t-info' }); }
    if (!pts) continue;
    out.push({ l, pts, motivos, pend, vagas:vagas.get(l._k) || [], ult });
  }
  return out.sort((a, b) => b.pts - a.pts || b.l.sistema - a.l.sistema);
}

function prAlternar() {
  _pr.aberto = !_pr.aberto;
  if (_pr.aberto) prMostrar(false); else renderPrioridade();
}
function prFiltro(v) { _pr.so = v; renderPrioridade(); }

async function prMostrar(forcar) {
  _pr.aberto = true;
  renderPrioridade();
  try { await prCarregar(forcar); } catch (e) { /* mostra o erro abaixo */ }
  renderPrioridade();
}

function renderPrioridade() {
  const el = $('v-prio');
  if (!el) return;
  const cab = (nota, botoes = '') => `<div class="panel-head"><div><div class="section-title">Contar primeiro</div>
    <div class="section-note">${nota}</div></div><div class="btn-row">${botoes}
    <button class="btn btn-sm btn-ghost" onclick="prAlternar()">${_pr.aberto ? 'Fechar' : 'Mostrar'}</button></div></div>`;
  if (!_pr.aberto) {
    el.innerHTML = cab('o que tem mais chance de estar errado: curva A, divergência antes, movimento desde a última contagem');
    return;
  }
  if (_pr.carregando || (!_pr.dados && !_pr.erro)) { el.innerHTML = cab('calculando…') + '<div class="skeleton" style="margin:12px">lendo 90 dias de movimentos e 12 meses de contagens…</div>'; return; }
  if (_pr.erro) { el.innerHTML = cab('não deu para calcular') + `<div class="aviso a-neg" style="margin:12px"><span class="aviso-ico">✕</span><div>${esc(_pr.erro.message || _pr.erro)}</div></div>`; return; }

  const ls = prCalcular();
  _pr.export = () => ls.map(x => ({ Pontos:x.pts, Produto:x.l.produto, Codigo:x.l.codigo, Lote:x.l.lote, Armazem:x.l.armazem,
    Saldo:x.l.sistema, Vagas:x.vagas.join(' '), Situacao:x.pend ? 'Não contado' : 'Contado', Motivos:x.motivos.map(m => m.t).join(' · ') }));
  const p = fatiar('v-prio', ls, _pr.so + ls.length + _pr.quando);
  const botoes = `<div class="seg">${[['pend', 'Não contados'], ['todos', 'Todos']].map(([v, t]) => `<button class="${_pr.so === v ? 'active' : ''}" onclick="prFiltro('${v}')">${t}</button>`).join('')}</div>
    <button class="btn btn-sm" onclick="prExportar()">Exportar Excel</button>
    <button class="btn btn-sm btn-ghost" onclick="prMostrar(true)">Recalcular</button>`;
  el.innerHTML = cab(`${num(ls.length)} linha(s) com motivo · calculado ${new Date(_pr.quando).toLocaleTimeString('pt-BR', { hour:'2-digit', minute:'2-digit' })}`, botoes) + `
    <div class="tbl-wrap"><table>
      <thead><tr><th class="num">Pontos</th><th>Produto</th><th>Lote</th><th>Arm.</th><th class="num">Saldo</th><th>Vagas</th><th>Por quê</th></tr></thead>
      <tbody>${p.itens.map(x => `<tr>
        <td class="num"><b>${x.pts}</b></td>
        <td class="nome">${esc(x.l.produto)}<div class="sub mono">${esc(x.l.codigo)}${x.pend ? '' : ' · já contado'}</div></td>
        <td class="mono">${esc(x.l.lote || '—')}</td><td class="mono">${esc(x.l.armazem)}</td>
        <td class="num">${num(x.l.sistema)}</td>
        <td class="mono">${x.vagas.length ? x.vagas.slice(0, 4).map(esc).join(', ') + (x.vagas.length > 4 ? ` +${x.vagas.length - 4}` : '') : '<span class="num-zero">sem vaga no mapa</span>'}</td>
        <td>${x.motivos.map(m => `<span class="tag ${m.c}" style="margin:1px 2px">${esc(m.t)}</span>`).join('')}</td>
      </tr>`).join('') || `<tr><td colspan="7" class="num-zero">${_pr.so === 'pend' ? 'Nada pendente com motivo: o que falta contar é de baixo risco.' : 'Nada com motivo.'}</td></tr>`}</tbody>
    </table></div>${barraPag('v-prio', p, 'linha(s)')}`;
}

function prExportar() {
  const dados = _pr.export ? _pr.export() : [];
  if (!dados.length) { toast('Nada para exportar.', 'warn'); return; }
  if (typeof XLSX === 'undefined') { toast('O exportador de Excel não carregou.', 'err'); return; }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dados), 'Contar primeiro');
  XLSX.writeFile(wb, `contar-primeiro-${prIso(new Date())}.xlsx`);
}
