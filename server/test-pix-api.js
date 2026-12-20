// Integração do Pix obrigatório, no padrão do test-api.js. Limpa o que cria no final e
// devolve a configuração do Pix como estava.
// Rodar com o servidor de pé (de preferência um só para teste, com a agenda aberta):
//   PORT=3002 FAKE_TODAY=AAAA-MM-DD node src/index.js      (outro terminal)
//   PIX_TEST_BASE=http://localhost:3002/api node test-pix-api.js
// Usa ADMIN_EMAIL / ADMIN_PASSWORD do .env. Não usa nenhuma chave Pix real.
require('dotenv').config();
const { crc16, parsePixCode, tlv } = require('./src/utils/pix');

const BASE = process.env.PIX_TEST_BASE || 'http://localhost:3001/api';
let pass = 0, fail = 0;
const created = { appts: [], recurring: [] };

function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
async function req(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await r.json(); } catch {}
  return { status: r.status, data };
}
const field = (code, id) => {
  const out = {}; let i = 0; const s = code.slice(0, -8);
  while (i < s.length) { const k = s.slice(i, i + 2), n = +s.slice(i + 2, i + 4); out[k] = s.slice(i + 4, i + 4 + n); i += 4 + n; }
  return out[id];
};

// Código "copia e cola" fictício, no formato do QR fixo de banco
const FAKE_KEY = '+5511999998888';
const fakeBody = tlv('00', '01') + tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', FAKE_KEY)) +
  tlv('52', '0000') + tlv('53', '986') + tlv('58', 'BR') + tlv('59', 'Fulano Teste') + tlv('60', 'Sao Paulo') +
  tlv('62', tlv('05', 'daqr0000')) + '6304';
const FAKE_CODE = fakeBody + crc16(fakeBody);

async function main() {
  const login = await req('POST', '/auth/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  const token = login.data?.token;
  if (!token) { console.log('Sem login de admin (confira ADMIN_EMAIL/ADMIN_PASSWORD no .env)'); process.exit(1); }

  const original = (await req('GET', '/business/pix', null, token)).data;

  // Data e horários livres: primeiro dia aberto dentro da agenda com 3+ horários
  const settings = (await req('GET', '/business/settings')).data;
  const svc = (await req('GET', '/services')).data[0];
  let date = null, free = [];
  for (let i = 0; i <= 7 && !date; i++) {
    const d = new Date(Date.now() + i * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    if (d > settings.agendaMaxDate) break;
    const s = (await req('GET', `/slots/available?date=${d}&duration=${svc.duration}`)).data;
    if (s?.available?.length >= 3) { date = d; free = s.available; }
  }
  if (!date) { console.log('Sem dia livre na agenda aberta (rode com FAKE_TODAY num domingo e a agenda aberta)'); process.exit(1); }
  console.log(`  (dia de teste: ${date} · serviço: ${svc.name} R$ ${svc.price})`);
  const body = (time, phone = '21999990001') => ({ clientName: 'Teste Pix', clientPhone: phone, serviceIds: [svc.id], date, time });

  console.log('\n── PIX DESLIGADO = FLUXO DE SEMPRE ─');
  await req('PUT', '/business/pix', { enabled: false }, token);
  ok('settings público: pixActive false', (await req('GET', '/business/settings')).data.pixActive === false);
  const off = await req('POST', '/appointments', body(free[0]));
  if (off.data?.id) created.appts.push(off.data.id);
  ok('agendamento sem Pix → 201 confirmado', off.status === 201 && off.data.status === 'confirmed', `(${off.status})`);
  ok('sem cobrança: paymentStatus none e sem pix', off.data?.paymentStatus === 'none' && !off.data?.pix && !off.data?.pixTxid);

  console.log('\n── CONFIGURAÇÃO (só admin) ─────────');
  ok('PUT /business/pix sem token → 401', (await req('PUT', '/business/pix', { enabled: true })).status === 401);
  ok('GET /business/pix sem token → 401', (await req('GET', '/business/pix')).status === 401);
  const noKey = await req('PUT', '/business/pix', { enabled: true, key: '', receiverName: '', city: '' }, token);
  ok('ligar sem chave → 400', noKey.status === 400, `(${noKey.status})`);
  const badCode = await req('PUT', '/business/pix', { pixCode: FAKE_CODE.slice(0, -4) + '0000' }, token);
  ok('código colado com CRC errado → 400', badCode.status === 400, `(${badCode.status})`);
  const badCpf = await req('PUT', '/business/pix', { keyType: 'cpf', key: '123' }, token);
  ok('CPF inválido → 400', badCpf.status === 400, `(${badCpf.status})`);
  const on = await req('PUT', '/business/pix', { pixCode: FAKE_CODE, receiverName: '', city: '', enabled: true }, token);
  ok('colar copia e cola do banco + ligar → ativo', on.status === 200 && on.data.active === true, JSON.stringify(on.data));
  ok('chave, tipo, nome e cidade tirados do código', on.data?.key === FAKE_KEY && on.data?.keyType === 'phone' && on.data?.receiverName === 'Fulano Teste' && on.data?.city === 'Sao Paulo');
  const pub = await req('GET', '/business/settings');
  ok('settings público: pixActive true', pub.data.pixActive === true);
  ok('settings público não expõe a chave', !JSON.stringify(pub.data).includes(FAKE_KEY.slice(3)));

  console.log('\n── AGENDAMENTO AGUARDANDO PAGAMENTO ─');
  const p = await req('POST', '/appointments', body(free[1], '21999990002'));
  if (p.data?.id) created.appts.push(p.data.id);
  ok('criar → 201', p.status === 201, `(${p.status} ${JSON.stringify(p.data)})`);
  ok('paymentStatus pending, status confirmed (segura o horário)', p.data?.paymentStatus === 'pending' && p.data?.status === 'confirmed');
  ok(`txid = AVANCE${p.data?.id}`, p.data?.pixTxid === `AVANCE${p.data?.id}` && p.data?.pix?.txid === `AVANCE${p.data?.id}`);
  ok('valor = total do serviço (snapshot)', p.data?.paymentAmount === svc.price && p.data?.pix?.amount === svc.price);
  const code = p.data?.pix?.payload || '';
  ok('copia e cola válido (CRC confere)', code && crc16(code.slice(0, -4)) === code.slice(-4));
  ok('copia e cola paga a chave configurada', parsePixCode(code).key === FAKE_KEY);
  ok('copia e cola com o valor exato', field(code, '54') === svc.price.toFixed(2));
  ok('resposta traz a política para mostrar antes de pagar', !!p.data?.pix?.policy);

  const slots = (await req('GET', `/slots/available?date=${date}&duration=${svc.duration}`)).data.available;
  ok('horário pendente sai da lista (segurado)', !slots.includes(free[1]));
  const dup = await req('POST', '/appointments', body(free[1], '21999990003'));
  if (dup.data?.id) created.appts.push(dup.data.id);
  ok('outro cliente no mesmo horário → 409', dup.status === 409, `(${dup.status})`);

  const look = await req('GET', '/appointments/lookup?phone=21999990002');
  const lp = look.data?.find((a) => a.id === p.data.id);
  ok('Meu agendamento devolve o QR enquanto pendente', !!lp?.pix?.payload && lp.pix.payload === code);

  console.log('\n── "JÁ PAGUEI" ─────────────────────');
  const wrong = await req('PATCH', `/appointments/${p.data.id}/payment-informed`, { phone: '21911112222' });
  ok('telefone errado → 404 (não revela o agendamento)', wrong.status === 404, `(${wrong.status})`);
  const noPhone = await req('PATCH', `/appointments/${p.data.id}/payment-informed`, {});
  ok('sem telefone → 400', noPhone.status === 400, `(${noPhone.status})`);
  const notPix = await req('PATCH', `/appointments/${off.data.id}/payment-informed`, { phone: '21999990001' });
  ok('agendamento sem cobrança → 400', notPix.status === 400, `(${notPix.status})`);
  const paid = await req('PATCH', `/appointments/${p.data.id}/payment-informed`, { phone: '(21) 99999-0002' });
  ok('telefone certo (formatado) → informed', paid.status === 200 && paid.data?.paymentStatus === 'informed' && !!paid.data?.paymentInformedAt, `(${paid.status})`);
  ok('continua confirmado', paid.data?.status === 'confirmed');
  const again = await req('PATCH', `/appointments/${p.data.id}/payment-informed`, { phone: '21999990002' });
  ok('tocar de novo → 200 (reabre o WhatsApp sem erro)', again.status === 200);
  const look2 = (await req('GET', '/appointments/lookup?phone=21999990002')).data.find((a) => a.id === p.data.id);
  ok('depois de informado não mostra mais o QR', look2 && !look2.pix && look2.paymentStatus === 'informed');

  console.log('\n── RYANN CANCELA / EDITA ───────────');
  const p2 = await req('POST', '/appointments', body(free[2], '21999990004'));
  if (p2.data?.id) created.appts.push(p2.data.id);
  ok('segundo pendente criado', p2.status === 201 && p2.data?.paymentStatus === 'pending');
  // Outro serviço com preço diferente que caiba no horário (os horários são de hora em hora)
  const svc2 = (await req('GET', '/services')).data.find((s) => s.id !== svc.id && s.price !== svc.price && s.duration <= 60);
  ok('há um segundo serviço para testar a edição', !!svc2);
  if (svc2) {
    const ed = await req('PUT', `/appointments/${p2.data.id}`, { ...body(free[2], '21999990004'), serviceIds: [svc2.id] }, token);
    ok('Ryann troca o serviço de um pendente → cobrança acompanha o preço novo', ed.status === 200 && ed.data?.paymentAmount === svc2.price && ed.data?.price === svc2.price, `(${ed.status} ${ed.data?.paymentAmount})`);
    const ed2 = await req('PUT', `/appointments/${p.data.id}`, { ...body(free[1], '21999990002'), serviceIds: [svc2.id] }, token);
    ok('em quem já informou o Pix, o valor pago não muda', ed2.status === 200 && ed2.data?.paymentAmount === svc.price, `(${ed2.data?.paymentAmount})`);
  }
  const cancel = await req('PATCH', `/appointments/${p2.data.id}/status`, { status: 'cancelled' }, token);
  ok('Ryann cancela pendente pelo painel', cancel.status === 200 && cancel.data?.status === 'cancelled');
  const slots2 = (await req('GET', `/slots/available?date=${date}&duration=${svc.duration}`)).data.available;
  ok('horário volta a ficar livre', slots2.includes(free[2]));
  const cancelPaid = await req('PATCH', `/appointments/${p.data.id}/status`, { status: 'cancelled' }, token);
  const list = (await req('GET', `/appointments?date=${date}`, null, token)).data;
  const refund = list.find((a) => a.id === p.data.id);
  ok('cancelado que já informou Pix fica marcado (reembolso pendente no painel)', cancelPaid.status === 200 && refund?.status === 'cancelled' && refund?.paymentStatus === 'informed');

  console.log('\n── FIXO NÃO PAGA PELO SITE ─────────');
  const dow = new Date(date + 'T12:00:00').getDay();
  const rb = await req('POST', '/slots/recurring', { clientName: 'Fixo Teste Pix', dayOfWeek: dow, time: '23:00', serviceIds: [svc.id] }, token);
  if (rb.data?.id) created.recurring.push(rb.data.id);
  const done = await req('POST', `/slots/recurring/${rb.data?.id}/complete`, { date }, token);
  if (done.data?.id) created.appts.push(done.data.id);
  ok('atendimento de fixo registrado sem cobrança', done.status === 201 && done.data?.paymentStatus === 'none' && !done.data?.pixTxid, `(${done.status} ${done.data?.paymentStatus})`);

  // ── LIMPEZA ──
  console.log('\n── LIMPEZA ─────────────────────────');
  for (const id of created.appts) await req('DELETE', `/appointments/${id}`, null, token);
  for (const id of created.recurring) await req('DELETE', `/slots/recurring/${id}`, null, token);
  await req('PUT', '/business/pix', {
    enabled: false, keyType: original.keyType, key: original.key, receiverName: original.receiverName, city: original.city, policy: original.policy,
  }, token);
  if (original.enabled) await req('PUT', '/business/pix', { enabled: true }, token);
  console.log(`  removidos ${created.appts.length} agendamento(s) e ${created.recurring.length} fixo(s); Pix restaurado`);

  console.log(`\n${pass} ok · ${fail} falha(s)\n`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
