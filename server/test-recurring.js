// Regressão: cliente fixo adiantado/remarcado x horários disponíveis.
// Caso real: quinta 24/12/2026, 11:00 livre no painel mas fora da página pública, porque uma
// exceção "move" antiga (fixo que já virou atendimento em outro horário) seguia ocupando 11:00.
//
// Roda sozinho, num banco SQLite próprio (NUNCA o de produção), chamando os controllers direto:
//   node test-recurring.js
// Cria/zera avance-test-recurring.db na pasta temporária do sistema a cada execução.
const path = require('path');
const { execSync } = require('child_process');

const DB_FILE = path.join(require('os').tmpdir(), 'avance-test-recurring.db');
process.env.DATABASE_URL = 'file:' + DB_FILE.replace(/\\/g, '/');
process.env.NODE_ENV = 'test';
process.env.FAKE_TODAY = '2026-12-21'; // segunda da semana do Natal

execSync('npx prisma db push --skip-generate --force-reset', {
  cwd: __dirname, env: process.env, stdio: 'ignore',
});

const prisma = require('./src/db');
const slots = require('./src/controllers/slotController');
const appts = require('./src/controllers/appointmentController');

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

// Chama um controller com req/res falsos e devolve { status, data }
function call(handler, { params = {}, query = {}, body = {} } = {}) {
  return new Promise((resolve) => {
    let status = 200;
    const res = {
      status(s) { status = s; return res; },
      json(data) { resolve({ status, data }); },
      send() { resolve({ status, data: null }); },
    };
    handler({ params, query, body, user: { id: 0, email: 'teste' }, ip: '127.0.0.1' }, res);
  });
}
const available = async (date, duration) =>
  (await call(slots.getAvailableSlots, { query: { date, duration: String(duration) } })).data;
const exceptionsOf = (recurringBlockId) => prisma.recurringException.findMany({ where: { recurringBlockId } });

let SERVICE; // serviço de 30 min usado nos fixos

async function reset() {
  await prisma.appointmentService.deleteMany();
  await prisma.appointment.deleteMany();
  await prisma.recurringException.deleteMany();
  await prisma.recurringBlockService.deleteMany();
  await prisma.recurringBlock.deleteMany();
  await prisma.dayBlock.deleteMany();
}

async function fixo(clientName, dayOfWeek, time) {
  return prisma.recurringBlock.create({
    data: { clientName, clientPhone: '21999990000', dayOfWeek, time, services: { create: [{ serviceId: SERVICE.id }] } },
  });
}

async function appt(clientName, date, time, totalDuration, extra = {}) {
  return prisma.appointment.create({
    data: { clientName, clientPhone: '21999990001', date, time, totalDuration, status: 'confirmed', ...extra },
  });
}

async function setup() {
  // Mesma configuração de produção na semana do Natal (21/12/2026)
  const hours = [
    [0, false, '09:00', '19:00'], [1, false, '07:00', '19:00'], [2, true, '06:00', '23:59'],
    [3, true, '06:00', '23:59'], [4, true, '01:00', '19:00'], [5, false, '00:00', '18:00'], [6, false, '07:00', '18:00'],
  ];
  for (const [dayOfWeek, isOpen, openTime, closeTime] of hours) {
    await prisma.businessHours.create({ data: { dayOfWeek, isOpen, openTime, closeTime } });
  }
  await prisma.setting.create({ data: { key: 'agendaOpen', value: 'true' } });
  await prisma.setting.create({ data: { key: 'agendaOpenUntil', value: '2026-12-24' } });
  SERVICE = await prisma.service.create({ data: { name: 'Corte', description: '', price: 35, duration: 30, active: true } });
}

async function main() {
  await setup();

  console.log('\n── 1. Remarcação dupla pela API (sexta → qui 11:00 → qui 15:00) ─');
  await reset();
  {
    const b = await fixo('Fixo Sexta', 5, '14:00');
    const r1 = await call(slots.createRecurringException, {
      params: { id: String(b.id) }, body: { originalDate: '2026-12-25', type: 'move', newDate: '2026-12-24', newTime: '11:00' },
    });
    const r2 = await call(slots.createRecurringException, {
      params: { id: String(b.id) }, body: { originalDate: '2026-12-24', type: 'move', newDate: '2026-12-24', newTime: '15:00' },
    });
    ok('as duas remarcações respondem 201', r1.status === 201 && r2.status === 201, `${r1.status}/${r2.status}`);
    const ex = await exceptionsOf(b.id);
    ok('só uma exceção ativa do fixo na semana', ex.length === 1, `(${ex.length}: ${ex.map((e) => `${e.originalDate}→${e.newTime}`).join(', ')})`);
    ok('a exceção que sobra é a última (qui 15:00)', ex.length === 1 && ex[0].newTime === '15:00');
    const s = await available('2026-12-24', 30);
    ok('qui 11:00 livre', s.available.includes('11:00'), JSON.stringify(s.available));
    ok('qui 15:00 ocupado', !s.available.includes('15:00'));
  }

  console.log('\n── 2. Exceção fantasma + atendimento realizado em outro horário ─');
  await reset();
  {
    const b = await fixo('Fixo Fantasma', 5, '14:00');
    await prisma.recurringException.create({
      data: { recurringBlockId: b.id, originalDate: '2026-12-25', type: 'move', newDate: '2026-12-24', newTime: '11:00' },
    });
    await appt('Fixo Fantasma', '2026-12-24', '15:00', 30, { recurringBlockId: b.id, status: 'completed' });
    const s = await available('2026-12-24', 30);
    ok('horário da exceção fantasma (11:00) livre', s.available.includes('11:00'), JSON.stringify(s.available));
    ok('horário do atendimento real (15:00) ocupado', !s.available.includes('15:00'));
  }

  console.log('\n── 2b. Atendimento do fixo cancelado → exceção volta a valer ─');
  await reset();
  {
    const b = await fixo('Fixo Cancelado Dia', 5, '14:00');
    await prisma.recurringException.create({
      data: { recurringBlockId: b.id, originalDate: '2026-12-25', type: 'move', newDate: '2026-12-24', newTime: '11:00' },
    });
    await appt('Fixo Cancelado Dia', '2026-12-24', '15:00', 30, { recurringBlockId: b.id, status: 'cancelled' });
    const s = await available('2026-12-24', 30);
    ok('qui 11:00 segue ocupado (fixo adiantado não realizado)', !s.available.includes('11:00'), JSON.stringify(s.available));
  }

  console.log('\n── 3. Remarcação simples (qua 09:00 → qui 10:00) ─');
  await reset();
  {
    const b = await fixo('Fixo Quarta', 3, '09:00');
    let w = await available('2026-12-23', 30);
    ok('sem exceção: qua 09:00 ocupado pelo fixo', !w.available.includes('09:00'));
    const r = await call(slots.createRecurringException, {
      params: { id: String(b.id) }, body: { originalDate: '2026-12-23', type: 'move', newDate: '2026-12-24', newTime: '10:00' },
    });
    ok('remarcação responde 201', r.status === 201, String(r.status));
    w = await available('2026-12-23', 30);
    const t = await available('2026-12-24', 30);
    ok('horário habitual (qua 09:00) vago', w.available.includes('09:00'));
    ok('novo horário (qui 10:00) ocupado', !t.available.includes('10:00'));
    // Mesmo concluído no novo horário, continua ocupado (agora pelo atendimento)
    const c = await call(slots.completeRecurring, { params: { id: String(b.id) }, body: { date: '2026-12-24', time: '10:00' } });
    ok('concluir o fixo no novo horário responde 201', c.status === 201, String(c.status));
    const t2 = await available('2026-12-24', 30);
    ok('qui 10:00 segue ocupado depois de concluído', !t2.available.includes('10:00'));
  }

  console.log('\n── 4. Cancelamento do fixo na semana ─');
  await reset();
  {
    const b = await fixo('Fixo Cancela', 3, '09:00');
    const r = await call(slots.createRecurringException, {
      params: { id: String(b.id) }, body: { originalDate: '2026-12-23', type: 'cancel' },
    });
    ok('cancelamento responde 201', r.status === 201, String(r.status));
    const w = await available('2026-12-23', 30);
    ok('horário habitual (qua 09:00) vago', w.available.includes('09:00'));
    // Cancelar depois de remarcar substitui a remarcação (uma exceção por semana)
    await call(slots.createRecurringException, {
      params: { id: String(b.id) }, body: { originalDate: '2026-12-23', type: 'move', newDate: '2026-12-24', newTime: '10:00' },
    });
    await call(slots.createRecurringException, {
      params: { id: String(b.id) }, body: { originalDate: '2026-12-23', type: 'cancel' },
    });
    const ex = await exceptionsOf(b.id);
    ok('remarcar e depois cancelar deixa só o cancelamento', ex.length === 1 && ex[0].type === 'cancel');
    const t = await available('2026-12-24', 30);
    ok('qui 10:00 livre depois do cancelamento', t.available.includes('10:00'));
    // A semana seguinte não é afetada
    const ex2 = await call(slots.createRecurringException, {
      params: { id: String(b.id) }, body: { originalDate: '2026-12-30', type: 'cancel' },
    });
    ok('exceção de outra semana não apaga a desta', ex2.status === 201 && (await exceptionsOf(b.id)).length === 2);
  }

  console.log('\n── 5. Caso real: quinta 24/12/2026 (agenda do painel) ─');
  await reset();
  {
    // Fixo de sexta adiantado para qui 11:00, concluído e depois editado para 10:00 (Corte + Reflexo, 60 min)
    const b = await fixo('Davi Alacazam', 5, '14:00');
    await prisma.recurringException.create({
      data: { recurringBlockId: b.id, originalDate: '2026-12-25', type: 'move', newDate: '2026-12-24', newTime: '11:00' },
    });
    const day = [
      ['Matheus', '01:00', 40], ['Dl souza', '02:00', 40], ['Gui', '03:00', 40], ['Vítor', '04:00', 40],
      ['Kevyn Charles', '05:00', 40], ['Paulista', '06:00', 60], ['Jonas Alves', '07:00', 30],
      ['Derick Tonin', '08:00', 30], ['Alacazam', '09:00', 30], ['Davi Alacazam', '10:00', 60, b.id],
      ['Deivisson', '13:00', 40], ['Guilherme de Andrade Freitas', '14:00', 40], ['Tiago Gody', '15:00', 30],
      ['Riquelme', '16:00', 60], ['Caio Lima', '17:00', 30], ['Cauê Lima', '18:00', 40],
    ];
    for (const [name, time, dur, blockId] of day) {
      await appt(name, '2026-12-24', time, dur, blockId ? { recurringBlockId: blockId } : {});
    }
    const s40 = await available('2026-12-24', 40);
    console.log(`  GET /slots/available?date=2026-12-24&duration=40 → ${JSON.stringify(s40)}`);
    ok('duração 40: só 11:00 disponível', JSON.stringify(s40.available) === '["11:00"]');
    const s30 = await available('2026-12-24', 30);
    ok('duração 30: só 11:00 disponível', JSON.stringify(s30.available) === '["11:00"]', JSON.stringify(s30.available));
    const r = await call(appts.createAppointment, {
      body: { clientName: 'Cliente Novo', clientPhone: '21980350062', serviceIds: [SERVICE.id], date: '2026-12-24', time: '11:00' },
    });
    ok('agendar 11:00 pelo site funciona', r.status === 201, `${r.status} ${JSON.stringify(r.data?.error || '')}`);
  }

  console.log(`\n${pass} ok, ${fail} falha(s)`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
