/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · RECEBIMENTO DE NF (comum ao painel e ao celular)

   Só para conseguir guardar o produto. Fluxo de uma nota:
     1. chegada  o conferente registra no celular (NF, filial,
                 remetente, transportadora, placa, armazém)
     2. entrada  a assistente lança a nota; o robô traz a nota de
                 entrada do ERP (erp_mov) com produto, lote, quantidade,
                 armazém e validade, pelo número da NF e pela filial
     3. guarda   o conferente guarda cada lote numa vaga do drive-in,
                 vendo onde o lote já está e as vagas livres do armazém

   Só PA e ME. Tabelas: recebimento_nf, recebimento_guarda
   (sql/migracao-recebimento.sql). Depende de: comum.js.
   ═══════════════════════════════════════════════════════════════ */

const RC_ARMAZENS = ['42', '48', '49', '85', '91', '94', '98', 'D2', 'D4', 'D5', 'D6', 'D7', 'D8', 'DE'];
// Armazéns que ficam no drive (mapa). O que entra em outro (DE, descarte de
// clientes; CE…) também é puxado para o pavilhão, mas sem vaga: o conferente
// só confirma a quantidade levada (guarda com posição RC_PAVILHAO, sem mapa).
// No painel vale o ARM_MAPEADOS do saldo-mapeado.js; esta é a mesma lista para o celular.
const RC_ARM_DRIVE = ['96', '42', '48', '49', '85', '91', '94', '98', 'D2', 'D4', 'D5', 'D6', 'D7', 'D8'];
const RC_PAVILHAO = 'PAVILHÃO';
// Entrou e já saiu (foi direto para a expedição): fecha o item sem vaga,
// como o pavilhão. Não mexe no mapa.
const RC_EXPEDICAO = 'EXPEDIÇÃO';
const rcSemVaga = p => p === RC_PAVILHAO || p === RC_EXPEDICAO;
const rcNoDrive = a => (typeof ARM_MAPEADOS !== 'undefined' ? ARM_MAPEADOS : RC_ARM_DRIVE).includes(normalizarArmazem(a));
// Armazém só fiscal (triangulação, compra e venda à ordem): a mercadoria não
// chega fisicamente, então nota de entrada aqui não pede registro de chegada.
const RC_ARM_FISCAL = ['96'];
const RC_HORAS_PARADA = 24;            // chegou e não deu entrada no ERP depois disso: destaque
const RC_INICIO = '2026-12-09';        // começo do recebimento: nota de entrada antes disso não cobra registro de chegada

/* Remetentes do grupo, para o conferente escolher em vez de digitar
   (lista M0_FILIAL do ERP, dez/2026). Simbiose, Bioma e Biagro na mesma
   cidade viram uma opção só. Cliente é digitado. */
const RC_REMETENTES = [
  ['Filiais', [
    'Simbiose/Bioma/Biagro Balsas MA', 'Simbiose/Bioma/Biagro Balsas MA II', 'Simbiose/Biagro Cambé PR', 'Simbiose/Bioma Campo Mourão PR',
    'Simbiose/Bioma/Biagro Canarana MT', 'Simbiose/Bioma/Biagro Cruz Alta RS', 'Bioma Curitiba PR', 'Simbiose/Bioma Dourados MS',
    'Simbiose/Bioma Dourados MS II', 'Bioma Fazenda Rio Grande PR', 'Simbiose/Bioma/Biagro Lucas do Rio Verde MT',
    'Simbiose/Bioma/Biagro Luís Eduardo Magalhães BA', 'Simbiose/Bioma/Biagro Porto Nacional TO', 'Simbiose/Bioma Ribeirão Preto SP',
    'Simbiose/Bioma/Biagro Rio Verde GO', 'Simbiose/Bioma/Biagro Uberlândia MG', 'Simbiose/Bioma/Biagro Vilhena RO',
  ]],
  ['Outras do grupo', [
    'Bio Grass Sementes Rio Verde GO', 'CL Biofer Ponta Grossa PR', 'CL Demeter Paragominas PA', 'CL Focal Varginha MG',
    'CL Harmonica Sinop MT', 'CL Lineus Campo Mourão PR', 'CL Milium Rio Verde GO', 'CL Movix Aparecida de Goiânia GO',
  ]],
];
const RC_REMETENTES_TODOS = RC_REMETENTES.flatMap(([, ls]) => ls);

/* Número de NF sem zeros e sem pontos: "000.049.546" → "49546". */
const rcNf = v => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '');
const rcUn = u => { const x = String(u || '').trim().toUpperCase(); return x === 'LT' || x === 'LTS' ? 'L' : x === 'KGS' ? 'KG' : x; };
const rcDia = iso => iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—';
const rcHora = ts => ts ? new Date(ts).toLocaleString('pt-BR', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' }) : '—';
const rcLote = l => String(l || '').trim().toUpperCase();

/* ═══════════ CADASTRO DE TRANSPORTADORAS E CLIENTES ═══════════
   recebimento_cadastro (sql/migracao-recebimento-cadastro.sql). Cresce
   sozinho: nome novo digitado na chegada é cadastrado ao salvar. Sem a
   tabela, a lista vem só das notas já registradas. */
const rcNomeCad = v => String(v || '').trim().replace(/\s+/g, ' ').toUpperCase();
const _rcCad = { lista:null, quando:0 };
async function rcCadastro(forcar = false) {
  if (!forcar && _rcCad.lista && Date.now() - _rcCad.quando < 5 * 60e3) return _rcCad.lista;
  const lista = { transportadora:[], cliente:[], ok:false };
  try {
    const rows = await buscarTudo(() => sb.from('recebimento_cadastro').select('id, tipo, nome, origem'));
    for (const r of rows) (lista[r.tipo] ||= []).push(r);
    for (const t of ['transportadora', 'cliente']) lista[t].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    lista.ok = true;
  } catch { /* sem a tabela: fica vazio */ }
  _rcCad.lista = lista; _rcCad.quando = Date.now();
  return lista;
}
// Nomes para sugerir: o cadastro + o que já foi digitado nas notas carregadas.
function rcSugestoes(tipo, recs = []) {
  const s = new Set((_rcCad.lista?.[tipo] || []).map(r => r.nome));
  for (const r of recs) {
    const v = tipo === 'transportadora' ? r.transportadora : (r.emitente && !RC_REMETENTES_TODOS.includes(r.emitente) ? r.emitente : '');
    if (v) s.add(rcNomeCad(v));
  }
  return [...s].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}
// Cadastra o nome se ainda não existe (erro de repetido é ignorado).
async function rcCadastrar(tipo, nome, quem) {
  const n = rcNomeCad(nome);
  if (!n || !_rcCad.lista?.ok) return;
  if ((_rcCad.lista[tipo] || []).some(r => r.nome === n)) return;
  try {
    const { data, error } = await sb.from('recebimento_cadastro').insert({ tipo, nome:n, origem:'digitado', criado_por:quem || null }).select('id, tipo, nome, origem').single();
    if (!error && data) { _rcCad.lista[tipo].push(data); _rcCad.lista[tipo].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')); }
  } catch { /* já existe ou sem tabela */ }
}

/* ═══════════ ENTRADA NO ERP (erp_mov) ═══════════
   Notas de entrada agrupadas por filial|número. Mesma NF de dois
   remetentes diferentes na mesma filial: escolhe pelo nome. */
function rcIndexarErp(rows) {
  const m = new Map();
  for (const r of rows || []) {
    // A busca já filtra as entradas; tipo_mov só confere quando vem junto.
    if ((r.tipo_mov && r.tipo_mov !== 'Entrada') || !r.nf) continue;
    const k = `${String(r.filial || '').trim()}|${rcNf(r.nf)}`;
    (m.get(k) || m.set(k, []).get(k)).push(r);
  }
  return m;
}
function rcErpDaNota(rec, idx) {
  const rs = idx?.get(`${String(rec.filial || '').trim()}|${rcNf(rec.nf)}`) || [];
  if (!rs.length) return [];
  const clis = [...new Set(rs.map(r => r.cli_cod || r.cli_nome))];
  if (clis.length < 2 || !rec.emitente) return rs;
  const pal = String(rec.emitente).toUpperCase().split(/\W+/).filter(p => p.length > 3);
  const nota = r => pal.filter(p => String(r.cli_nome || '').toUpperCase().includes(p)).length;
  const melhor = Math.max(...rs.map(nota));
  return melhor ? rs.filter(r => nota(r) === melhor) : rs;
}

/* Os itens a guardar: o que entrou no ERP, por código + lote + armazém,
   com o que já foi guardado (recebimento_guarda) de cada um. */
function rcItens(erp, guardas) {
  const g = new Map();
  const k = (c, l, a) => `${normalizarCodigo(c)}|${rcLote(l)}|${normalizarArmazem(a)}`;
  for (const r of erp || []) {
    const kk = k(r.codigo, r.lote, r.armazem);
    const x = g.get(kk) || g.set(kk, { k:kk, codigo:normalizarCodigo(r.codigo), descricao:r.descricao, lote:rcLote(r.lote), armazem:normalizarArmazem(r.armazem),
      un:rcUn(r.um), quantidade:0, validade:r.dt_validade || null, guardado:0, guardas:[] }).get(kk);
    x.quantidade += Number(r.quantidade) || 0;
  }
  for (const gd of guardas || []) {
    const x = g.get(k(gd.codigo, gd.lote, gd.armazem)) || [...g.values()].find(i => i.codigo === normalizarCodigo(gd.codigo) && i.lote === rcLote(gd.lote));
    if (!x) continue;
    x.guardado += Number(gd.quantidade) || 0;
    x.guardas.push(gd);
  }
  return [...g.values()].map(x => ({ ...x, drive:rcNoDrive(x.armazem), falta:Math.max(0, x.quantidade - x.guardado) }));
}

/* ═══════════ STATUS ═══════════ */
// Tipo da nota na chegada. Recusa: o remetente é o cliente que recusou.
// Triangulação só se marca no painel (nota fiscal que não chega) e tira
// a nota do recebimento.
const RC_TIPOS = {
  normal:       { rot:'Normal' },
  recusa:       { rot:'Recusa (cliente recusou a entrega)', cliente:'Cliente que recusou', tag:'Recusa' },
};
const rcTriang = r => r?.tipo_nota === 'triangulacao';
const rcTipoTag = r => RC_TIPOS[r?.tipo_nota]?.tag ? `<span class="tag t-warn rc-tipo">${RC_TIPOS[r.tipo_nota].tag}</span>` : '';
const RC_STATUS = {
  triangulacao: { rot:'Triangulação (sem chegada)', cls:'mute', ordem:10 },
  cancelada:  { rot:'Cancelada',                 cls:'mute', ordem:9 },
  erp:        { rot:'Aguardando entrada no ERP', cls:'alt',  ordem:2 },
  guardar:    { rot:'Para guardar',              cls:'info', ordem:1 },
  guardada:   { rot:'Guardada',                  cls:'ok',   ordem:8 },
};
function rcStatus(rec, itens) {
  if (rec.cancelado) return 'cancelada';
  if (rcTriang(rec)) return 'triangulacao';
  if (!itens?.length) return 'erp';
  return itens.some(i => i.falta > 0.001) ? 'guardar' : 'guardada';
}
// Chegou há mais de RC_HORAS_PARADA e ainda não deu entrada no ERP.
const rcParada = (rec, itens) => !rec.cancelado && !rcTriang(rec) && rec.chegou_em && !itens?.length && Date.now() - new Date(rec.chegou_em).getTime() > RC_HORAS_PARADA * 3600e3;

/* ═══════════ TEMPOS ═══════════
   chegada   recebimento_nf.chegou_em (o conferente registrou)
   ERP       recebimento_nf.erp_visto_em (o robô trouxe a nota lançada;
             precisão de uma hora, ver sql/migracao-recebimento-tempo.sql)
   guardado  a última guarda, quando a nota fica toda guardada
   Horas corridas. Nota lançada antes de o caminhão chegar conta 0. */
function rcTempos(rec, itens) {
  const t = v => v ? new Date(v).getTime() : null;
  const cheg = t(rec.chegou_em), erp = t(rec.erp_visto_em);
  const gs = (itens || []).flatMap(i => i.guardas || []).map(g => t(g.created_at)).filter(Boolean);
  const toda = (itens || []).length && itens.every(i => i.falta <= 0.001);
  const fim = toda && gs.length ? Math.max(...gs) : null;
  const h = (a, b) => a && b ? Math.max(0, (b - a) / 3600e3) : null;
  return { ateErp:h(cheg, erp), ateGuardar:h(erp ? Math.max(erp, cheg || 0) : null, fim), total:h(cheg, fim), primeiraGuarda:gs.length ? Math.min(...gs) : null, fim };
}
// 0,5 → "30 min" · 5,25 → "5 h 15" · 30 → "1 d 6 h"
function rcHoras(h) {
  if (h === null || h === undefined || !Number.isFinite(h)) return '—';
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 24) { const m = Math.round((h % 1) * 60); return `${Math.floor(h)} h${m ? ' ' + String(m).padStart(2, '0') : ''}`; }
  const d = Math.floor(h / 24), r = Math.round(h % 24);
  return `${d} d${r ? ' ' + r + ' h' : ''}`;
}
const rcMediana = vs => { const a = vs.filter(v => v !== null && Number.isFinite(v)).sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

/* ═══════════ VAGAS PARA GUARDAR ═══════════
   Armazém de cada linha: tabela drive_armazem; sem ela, a planilha de
   11/11/2026 (a mesma do layout 3D). */
const RC_ARM_PLANILHA = [
  ['A2', 29, 30, '42'], ['A2', 31, 36, 'D2'],
  ['A1', 1, 12, '42'], ['A1', 13, 14, 'D8'], ['A1', 15, 20, 'D2'], ['A1', 21, 21, '91 D7'], ['A1', 22, 25, 'D7'], ['A1', 26, 32, '94'],
  ['B1', 1, 23, '42'], ['B1', 24, 24, 'D2'], ['B1', 25, 25, ''], ['B1', 26, 26, '94'], ['B1', 27, 28, '91'], ['B1', 29, 29, 'D4 D5 D6'], ['B1', 30, 36, 'D7'],
  ['B2', 1, 7, 'D7'], ['B2', 8, 8, 'D5 D4'], ['B2', 9, 9, '91'], ['B2', 10, 10, '48'], ['B2', 11, 36, '42'],
];
let _rcRegras = null;
async function rcRegrasLinhas() {
  if (_rcRegras) return _rcRegras;
  const m = new Map();
  for (const [c, a, b, arms] of RC_ARM_PLANILHA)
    for (let n = a; n <= b; n++) m.set(`${c}-${String(n).padStart(2, '0')}`, String(arms).split(/\s+/).filter(Boolean));
  try {
    const { data, error } = await sb.from('drive_armazem').select('linha, armazens');
    if (!error) for (const r of data || []) m.set(r.linha, (r.armazens || []).map(normalizarArmazem));
  } catch { /* fica a planilha */ }
  return (_rcRegras = m);
}
// O que está ocupando cada vaga agora (mapa + contagem pendente).
async function rcOcupacao() {
  const campos = 'id, posicao, codigo, produto_nome, lote, armazem, quantidade';
  const [h, l] = await Promise.all([
    buscarTudo(() => sb.from('historico').select(campos).eq('ocupacao_ativa', true).not('posicao', 'is', null)),
    buscarTudo(() => sb.from('lancamentos').select(campos).eq('status', 'pendente').eq('ocupacao_ativa', true).not('posicao', 'is', null)),
  ]);
  // _tab: de que tabela veio (somar no mesmo palete atualiza a tabela certa).
  return [...h.map(r => ({ ...r, _tab:'historico' })), ...l.map(r => ({ ...r, _tab:'lancamentos' }))];
}
/* Sugestões para guardar um lote:
     mesmo   vagas onde esse lote já está (o que tem e quanto)
     linhas  linhas do armazém com vaga livre: primeiro as que já têm
             esse lote, depois as vazias, depois as outras */
function rcSugerir({ codigo, lote, armazem }, ocup, regras) {
  const cod = normalizarCodigo(codigo), lt = String(lote || '').trim().toUpperCase(), arm = normalizarArmazem(armazem);
  const porPos = new Map();
  for (const o of ocup) (porPos.get(o.posicao) || porPos.set(o.posicao, []).get(o.posicao)).push(o);
  const mesmo = ocup.filter(o => normalizarCodigo(o.codigo) === cod && String(o.lote || '').trim().toUpperCase() === lt)
    .map(o => ({ pos:o.posicao, qtd:Number(o.quantidade) || 0, arm:normalizarArmazem(o.armazem) }));
  const linhasDoLote = new Set(mesmo.map(m => linhaDaPosicao(m.pos)));
  const linhas = [];
  for (const pav of Object.keys(MAPA_POSICOES)) for (const di of Object.keys(MAPA_POSICOES[pav])) for (const ln of Object.keys(MAPA_POSICOES[pav][di])) {
    const linha = `${di}-${ln}`;
    const arms = regras.get(linha) || [];
    if (arm && arms.length && !arms.includes(arm) && !linhasDoLote.has(linha)) continue;
    if (arm && !arms.length && !linhasDoLote.has(linha)) continue;
    // Andar de baixo primeiro, depois a vaga (1, 2, 3…).
    const pos = posicoesDaLinha(pav, di, ln).sort((a, b) => { const [, , aa, al] = a.split('-').map(Number), [, , ba, bl] = b.split('-').map(Number); return aa - ba || al - bl; });
    const livres = pos.filter(p => !porPos.has(p));
    if (!livres.length) continue;
    const ocupadas = pos.filter(p => porPos.has(p));
    const outros = new Set(ocupadas.flatMap(p => porPos.get(p).map(o => `${normalizarCodigo(o.codigo)}|${String(o.lote || '').trim().toUpperCase()}`)));
    const tipo = linhasDoLote.has(linha) ? 'lote' : !ocupadas.length ? 'vazia' : 'outra';
    linhas.push({ linha, livres, total:pos.length, tipo, outros:outros.size, arms });
  }
  const ordem = { lote:0, vazia:1, outra:2 };
  linhas.sort((a, b) => ordem[a.tipo] - ordem[b.tipo] || a.outros - b.outros || b.livres.length - a.livres.length || a.linha.localeCompare(b.linha));
  return { mesmo, linhas };
}
