/* ═══════════════════════════════════════════════════════════════
   SIMBIOSE · RECEBIMENTO DE NF (comum ao painel e ao celular)

   Fluxo de uma nota:
     1. chegada     o conferente registra no celular (NF, filial,
                    remetente, transportadora, placa, volumes)
     2. XML         gestor ou assistente importa no painel: itens com
                    lote, fabricação, validade e quantidade
     3. conferência o conferente marca cada item ok ou problema
     4. entrada     o robô traz a nota de entrada do ERP (erp_mov) e
                    o sistema compara com o XML, lote por lote
     5. guarda      o conferente guarda cada lote numa vaga do drive-in

   Problema na conferência fica em destaque no painel até o gestor ou
   o assistente resolver. Só PA e ME.

   Tabelas: recebimento_nf, recebimento_item (sql/migracao-recebimento.sql).
   Depende de: comum.js.
   ═══════════════════════════════════════════════════════════════ */

const RC_TIPOS_PROBLEMA = ['Falta', 'Sobra', 'Avaria', 'Lote diferente', 'Validade diferente', 'Produto trocado', 'Outro'];
const RC_ARMAZENS = ['42', 'D2', '98', 'D8', '49', '85', '91', '94', 'D4', 'D5', 'D6', 'D7'];
const RC_HORAS_PARADA = 24;            // chegou e não deu entrada no ERP depois disso: destaque
// CNPJ do destinatário → filial (o que não estiver aqui vai pelo nome).
const RC_CNPJ_FILIAL = { '08879643000169':'010001' };

/* Número de NF sem zeros e sem pontos: "000.049.546" → "49546". */
const rcNf = v => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '');
const rcUn = u => { const x = String(u || '').trim().toUpperCase(); return x === 'LT' || x === 'LTS' ? 'L' : x === 'KGS' ? 'KG' : x; };
const rcNum = v => Number(String(v ?? '').trim()) || 0;
const rcDia = iso => iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—';
const rcHora = ts => ts ? new Date(ts).toLocaleString('pt-BR', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' }) : '—';

/* ═══════════ XML DA NF-e ═══════════ */
function rcLerXml(texto) {
  const doc = new DOMParser().parseFromString(texto, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('o arquivo não é um XML válido');
  const um = (pai, tag) => pai?.getElementsByTagName(tag)?.[0] || null;
  const txt = (pai, tag) => (um(pai, tag)?.textContent || '').trim();
  const inf = um(doc, 'infNFe');
  if (!inf) throw new Error('não é o XML de uma NF-e (falta infNFe)');
  const ide = um(inf, 'ide'), emit = um(inf, 'emit'), dest = um(inf, 'dest'), transp = um(inf, 'transp');
  const chave = (txt(doc, 'chNFe') || String(inf.getAttribute('Id') || '').replace(/^NFe/, '')).replace(/\D/g, '');
  const adic = txt(inf, 'infCpl');
  const pedido = (adic.match(/pedido(?:\s+de\s+venda)?\s*:?\s*(\d{4,})/i) || [])[1] || '';
  const itens = [];
  for (const det of inf.getElementsByTagName('det')) {
    const prod = um(det, 'prod');
    const base = {
      n_item:     Number(det.getAttribute('nItem')) || itens.length + 1,
      codigo:     txt(prod, 'cProd'),
      descricao:  txt(prod, 'xProd'),
      un:         rcUn(txt(prod, 'uCom')),
      quantidade: rcNum(txt(prod, 'qCom')),
      valor:      rcNum(txt(prod, 'vProd')),
    };
    const rastros = [...prod.getElementsByTagName('rastro')];
    if (rastros.length) {
      // Um item com dois lotes vira duas linhas (a quantidade de cada lote).
      for (const r of rastros) itens.push({ ...base,
        quantidade: rcNum(txt(r, 'qLote')) || base.quantidade,
        valor:      rastros.length > 1 ? null : base.valor,
        lote:       txt(r, 'nLote').toUpperCase(),
        dt_fabricacao: txt(r, 'dFab') || null,
        dt_validade:   txt(r, 'dVal') || null });
    } else {
      // Sem <rastro>: tenta o "Lote: …" das informações do produto.
      const ad = txt(det, 'infAdProd');
      const lote = (ad.match(/lote\s*:?\s*([A-Z0-9][\w\-\/.]*)/i) || [])[1] || '';
      const br = re => { const m = ad.match(re); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
      itens.push({ ...base, lote:lote.toUpperCase(),
        dt_fabricacao: br(/fabr?\.?\s*:?\s*(\d{2})\/(\d{2})\/(\d{4})/i),
        dt_validade:   br(/valid(?:ade)?\.?\s*:?\s*(\d{2})\/(\d{2})\/(\d{4})/i) });
    }
  }
  const vol = um(transp, 'vol');
  const destCnpj = txt(dest, 'CNPJ') || txt(dest, 'CPF');
  const destNome = txt(dest, 'xNome'), destMun = txt(um(dest, 'enderDest'), 'xMun');
  let filial = RC_CNPJ_FILIAL[destCnpj] || null;
  if (!filial && typeof resolverFilial === 'function') {
    const f = resolverFilial(destNome) || resolverFilial(txt(dest, 'xFant'));
    filial = f?.codigos?.[0] || null;
  }
  return {
    nf:             rcNf(txt(ide, 'nNF')),
    serie:          txt(ide, 'serie'),
    chave:          chave || null,
    natureza:       txt(ide, 'natOp'),
    emissao:        txt(ide, 'dhEmi') || txt(ide, 'dEmi') || null,
    emitente_cnpj:  txt(emit, 'CNPJ') || txt(emit, 'CPF'),
    emitente:       txt(emit, 'xFant') || txt(emit, 'xNome'),
    dest_cnpj:      destCnpj, dest_nome:destNome, dest_mun:destMun,
    filial,
    forCruzAlta:    !destMun || /CRUZ ALTA/i.test(destMun),
    transportadora: txt(um(transp, 'transporta'), 'xNome'),
    placa:          (txt(um(transp, 'veicTransp'), 'placa') || '').toUpperCase(),
    volumes:        rcNum(txt(vol, 'qVol')) || null,
    especie:        txt(vol, 'esp'),
    peso:           rcNum(txt(vol, 'pesoB')) || rcNum(txt(vol, 'pesoL')) || null,
    valor:          rcNum(txt(um(inf, 'ICMSTot'), 'vNF')) || null,
    pedido_ref:     pedido,
    itens,
  };
}

/* ═══════════ ENTRADA NO ERP (erp_mov) ═══════════
   Notas de entrada agrupadas por filial|número. Mesma NF de dois
   remetentes diferentes na mesma filial: escolhe pelo nome. */
function rcIndexarErp(rows) {
  const m = new Map();
  for (const r of rows || []) {
    if (r.tipo_mov !== 'Entrada' || !r.nf) continue;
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
  // Mais de um remetente com o mesmo número: fica com o de nome parecido.
  const pal = String(rec.emitente).toUpperCase().split(/\W+/).filter(p => p.length > 3);
  const nota = r => pal.filter(p => String(r.cli_nome || '').toUpperCase().includes(p)).length;
  const melhor = Math.max(...rs.map(nota));
  return melhor ? rs.filter(r => nota(r) === melhor) : rs;
}

/* XML × ERP, lote por lote (sem lote, pelo código). */
function rcComparar(itens, erp) {
  const k = x => x.lote ? `L|${String(x.lote).trim().toUpperCase()}` : `C|${normalizarCodigo(x.codigo)}`;
  const g = new Map();
  for (const it of itens || []) {
    const x = g.get(k(it)) || g.set(k(it), { lote:it.lote, desc:it.descricao, xml:0, unX:it.un, erp:0, unE:'', arms:new Set(), codigo:null }).get(k(it));
    x.xml += Number(it.quantidade) || 0;
  }
  for (const r of erp || []) {
    const x = g.get(k(r)) || g.set(k(r), { lote:r.lote, desc:r.descricao, xml:0, unX:'', erp:0, unE:'', arms:new Set(), codigo:null }).get(k(r));
    x.erp += Number(r.quantidade) || 0;
    x.unE = rcUn(r.um); x.codigo = normalizarCodigo(r.codigo);
    if (r.armazem) x.arms.add(normalizarArmazem(r.armazem));
    if (!x.desc) x.desc = r.descricao;
  }
  return [...g.values()].map(x => {
    let sit = 'ok';
    if (!x.erp) sit = 'falta-erp';
    else if (!x.xml) sit = 'so-erp';
    else if (x.unX && x.unE && x.unX !== x.unE) sit = 'unidade';
    else if (Math.abs(x.xml - x.erp) > 0.001) sit = 'qtd';
    return { ...x, arms:[...x.arms], sit };
  });
}
const RC_SIT_TXT = {
  'ok':'bate', 'falta-erp':'não entrou no ERP', 'so-erp':'entrou no ERP e não está no XML',
  'unidade':'unidade diferente', 'qtd':'quantidade diferente',
};

/* ═══════════ STATUS ═══════════ */
const RC_STATUS = {
  cancelada:  { rot:'Cancelada',               cls:'mute', ordem:9 },
  esperando:  { rot:'Esperando chegar',        cls:'mute', ordem:7 },
  semxml:     { rot:'Falta o XML',             cls:'warn', ordem:2 },
  conferir:   { rot:'Falta conferir',          cls:'info', ordem:3 },
  problema:   { rot:'Com problema',            cls:'neg',  ordem:1 },
  erp:        { rot:'Aguardando entrada no ERP', cls:'alt', ordem:4 },
  guardar:    { rot:'Para guardar',            cls:'info', ordem:5 },
  guardada:   { rot:'Guardada',                cls:'ok',   ordem:8 },
};
function rcStatus(rec, itens, erp) {
  if (rec.cancelado) return 'cancelada';
  if (rec.conferencia === 'problema' && !rec.resolvido_em) return 'problema';
  if (!rec.chegou_em) return 'esperando';
  if (!rec.xml_em) return 'semxml';
  if (!rec.conferencia) return 'conferir';
  if (!erp?.length) return 'erp';
  const total = (itens || []).reduce((s, i) => s + (Number(i.quantidade) || 0), 0);
  const guard = (itens || []).reduce((s, i) => s + (Number(i.guardado) || 0), 0);
  return total > 0 && guard + 0.001 < total ? 'guardar' : 'guardada';
}
// Chegou há mais de RC_HORAS_PARADA e ainda não deu entrada no ERP.
const rcParada = (rec, erp) => !rec.cancelado && rec.chegou_em && !erp?.length && Date.now() - new Date(rec.chegou_em).getTime() > RC_HORAS_PARADA * 3600e3;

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
  return [...h, ...l];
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
