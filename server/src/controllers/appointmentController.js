const prisma = require('../db');
const { audit } = require('../utils/audit');
const { lunchBreak } = require('../utils/businessRules');
const { getAgendaState, brToday, getPixConfig } = require('../utils/settings');
const { buildPixPayload, txidFor } = require('../utils/pix');
const { recurringOccupied } = require('../utils/recurring');
const { normalizePhone, isValidBRPhone } = require('../utils/phone');

function timeToMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

const APPOINTMENT_INCLUDE = {
  services: { include: { service: true } },
};

// Identifica o cliente pelo telefone normalizado (só dígitos): agendamentos antigos foram
// salvos formatados ("(21) 98035-0062") e os novos só com dígitos — sem normalizar, o mesmo
// cliente vira dois. Sem telefone (cliente fixo sem número), cai no nome.
function clientKey(appt) {
  return normalizePhone(appt.clientPhone) || `nome:${appt.clientName.trim().toLowerCase()}`;
}

// Dados do Pix para um agendamento aguardando pagamento (null se não houver o que cobrar).
// O código é montado na hora com a chave atual do Ryann, o valor guardado e o txid do agendamento.
function pixFor(appt, cfg) {
  if (!cfg?.active || appt.paymentStatus !== 'pending' || !(appt.paymentAmount > 0)) return null;
  try {
    const txid = appt.pixTxid || txidFor(appt.id);
    return {
      txid,
      amount: appt.paymentAmount,
      payload: buildPixPayload({ key: cfg.key, name: cfg.receiverName, city: cfg.city, amount: appt.paymentAmount, txid }),
      receiverName: cfg.receiverName,
      policy: cfg.policy,
    };
  } catch (e) {
    console.error('[pixFor]', e.message);
    return null;
  }
}

exports.createAppointment = async (req, res) => {
  const { clientName, clientPhone, serviceIds, date, time, notes } = req.body;

  if (!clientName || !clientPhone || !Array.isArray(serviceIds) || serviceIds.length === 0 || !date || !time) {
    return res.status(400).json({ error: 'Dados incompletos' });
  }
  if (clientName.length > 120 || (notes && notes.length > 500)) {
    return res.status(400).json({ error: 'Texto muito longo' });
  }
  if (serviceIds.length > 20) {
    return res.status(400).json({ error: 'Serviços demais' });
  }

  if (!isValidBRPhone(clientPhone)) {
    return res.status(400).json({ error: 'Telefone inválido. Use DDD + número (ex: (21) 98035-0062).' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'Data inválida' });
  }
  if (!/^\d{2}:\d{2}$/.test(time)) {
    return res.status(400).json({ error: 'Horário inválido' });
  }
  const phoneDigits = normalizePhone(clientPhone);

  // Janela de agendamento: agenda precisa estar aberta e a data até o teto (sábado da semana)
  const today = brToday();
  if (date < today) {
    return res.status(409).json({ error: 'Não é possível agendar em data passada' });
  }
  const agenda = await getAgendaState(today);
  if (!agenda.open) {
    return res.status(409).json({ error: 'A agenda está fechada no momento. Aguarde a abertura para marcar.' });
  }
  if (date > agenda.ceiling) {
    return res.status(409).json({ error: `A agenda está aberta só até ${agenda.ceiling.split('-').reverse().join('/')}` });
  }

  // Pix obrigatório (quando o Ryann ligou): o agendamento nasce aguardando pagamento e
  // segura o horário sem prazo — só o Ryann cancela. Desligado, nada muda.
  const pixCfg = await getPixConfig();

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Busca os serviços solicitados
      const services = await tx.service.findMany({
        where: { id: { in: serviceIds.map(Number) }, active: true },
      });
      if (services.length !== serviceIds.length) {
        throw { status: 400, error: 'Um ou mais serviços não encontrados' };
      }

      const totalPrice    = Math.round(services.reduce((s, sv) => s + sv.price, 0) * 100) / 100;
      const totalDuration = services.reduce((s, sv) => s + sv.duration, 0);
      const startMin      = timeToMinutes(time);
      const endMin        = startMin + totalDuration;

      // Verifica horário de funcionamento
      const dayOfWeek = new Date(date + 'T12:00:00').getDay();
      const bh = await tx.businessHours.findFirst({ where: { dayOfWeek } });
      if (bh && !bh.isOpen) throw { status: 409, error: 'Barbearia fechada neste dia' };
      if (bh) {
        if (startMin < timeToMinutes(bh.openTime) || endMin > timeToMinutes(bh.closeTime)) {
          throw { status: 409, error: 'Fora do horário de funcionamento' };
        }
      }

      // Horário de almoço (12h–13h, seg a sex)
      const lunch = lunchBreak(dayOfWeek);
      if (lunch && startMin < lunch.end && endMin > lunch.start) {
        throw { status: 409, error: 'Horário de almoço (12h às 13h)' };
      }

      // Verifica bloqueio de dia
      const dayBlock = await tx.dayBlock.findFirst({ where: { date } });
      if (dayBlock) {
        if (!dayBlock.startTime) throw { status: 409, error: 'Dia bloqueado na agenda' };
        const blockStart = timeToMinutes(dayBlock.startTime);
        const blockEnd   = timeToMinutes(dayBlock.endTime);
        if (startMin < blockEnd && endMin > blockStart) {
          throw { status: 409, error: 'Horário bloqueado na agenda' };
        }
      }

      // Verifica conflito com outros agendamentos (considera duração de cada um)
      const existing = await tx.appointment.findMany({
        where: { date, status: { in: ['confirmed', 'completed'] } },
        select: { time: true, totalDuration: true },
      });
      for (const appt of existing) {
        const aStart = timeToMinutes(appt.time);
        const aEnd   = aStart + (appt.totalDuration || 30);
        if (startMin < aEnd && endMin > aStart) {
          throw { status: 409, error: 'Horário já ocupado' };
        }
      }

      // Verifica conflito com horários fixos (recorrentes), já com adiantamentos/cancelamentos da semana
      const recurringOcc = await recurringOccupied(tx, date);
      for (const o of recurringOcc) {
        if (startMin < o.end && endMin > o.start) {
          throw { status: 409, error: 'Horário reservado para cliente fixo' };
        }
      }

      const charge = pixCfg.active && totalPrice > 0;
      const created = await tx.appointment.create({
        data: {
          clientName,
          clientPhone: phoneDigits,
          date,
          time,
          notes: notes || '',
          price: totalPrice,
          totalDuration,
          ...(charge ? { paymentStatus: 'pending', paymentAmount: totalPrice } : {}),
          services: {
            create: serviceIds.map((id) => ({ serviceId: Number(id) })),
          },
        },
        include: APPOINTMENT_INCLUDE,
      });
      if (!charge) return created;
      // txid depende do id, que só existe depois de criar
      return tx.appointment.update({
        where: { id: created.id },
        data: { pixTxid: txidFor(created.id) },
        include: APPOINTMENT_INCLUDE,
      });
    });

    const pix = pixFor(result, pixCfg);
    res.status(201).json(pix ? { ...result, pix } : result);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.error });
    console.error('[createAppointment]', e);
    res.status(500).json({ error: 'Erro ao criar agendamento' });
  }
};

exports.getAppointments = async (req, res) => {
  const { date, status } = req.query;
  try {
    const where = {};
    if (date)   where.date   = date;
    if (status) where.status = status;
    const appointments = await prisma.appointment.findMany({
      where,
      include: APPOINTMENT_INCLUDE,
      orderBy: [{ date: 'asc' }, { time: 'asc' }],
    });
    res.json(appointments);
  } catch (e) {
    console.error('[getAppointments]', e);
    res.status(500).json({ error: 'Erro ao buscar agendamentos' });
  }
};

exports.updateStatus = async (req, res) => {
  const { status } = req.body;
  const allowed = ['confirmed', 'completed', 'no_show', 'cancelled'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'Status inválido' });
  try {
    const appointment = await prisma.appointment.update({
      where: { id: parseInt(req.params.id) },
      data: { status },
      include: APPOINTMENT_INCLUDE,
    });
    audit(req, 'appointment.updateStatus', { id: appointment.id, status });
    res.json(appointment);
  } catch (e) {
    console.error('[updateStatus]', e);
    res.status(500).json({ error: 'Erro ao atualizar status' });
  }
};

exports.cancelAppointment = async (req, res) => {
  try {
    const appointment = await prisma.appointment.update({
      where: { id: parseInt(req.params.id) },
      data: { status: 'cancelled' },
    });
    audit(req, 'appointment.cancel', { id: appointment.id });
    res.json(appointment);
  } catch (e) {
    console.error('[cancelAppointment]', e);
    res.status(500).json({ error: 'Erro ao cancelar agendamento' });
  }
};

exports.deleteAppointment = async (req, res) => {
  try {
    await prisma.appointment.delete({ where: { id: parseInt(req.params.id) } });
    audit(req, 'appointment.delete', { id: parseInt(req.params.id) });
    res.status(204).send();
  } catch (e) {
    console.error('[deleteAppointment]', e);
    res.status(500).json({ error: 'Erro ao excluir agendamento' });
  }
};

exports.lookupByPhone = async (req, res) => {
  const { phone } = req.query;
  if (!phone) return res.status(400).json({ error: 'Telefone é obrigatório' });
  if (!isValidBRPhone(phone)) return res.status(400).json({ error: 'Telefone inválido' });
  try {
    const today = brToday();
    const target = normalizePhone(phone);
    // Busca os confirmados futuros e compara por dígitos — independente de formatação
    const appointments = await prisma.appointment.findMany({
      where: { date: { gte: today }, status: { in: ['confirmed'] } },
      include: APPOINTMENT_INCLUDE,
      orderBy: [{ date: 'asc' }, { time: 'asc' }],
    });
    const pixCfg = await getPixConfig();
    res.json(
      appointments
        .filter((a) => normalizePhone(a.clientPhone) === target)
        .map((a) => {
          const pix = pixFor(a, pixCfg);
          return pix ? { ...a, pix } : a;
        })
    );
  } catch (e) {
    console.error('[lookupByPhone]', e);
    res.status(500).json({ error: 'Erro ao buscar agendamentos' });
  }
};

exports.getStats = async (req, res) => {
  try {
    const today  = brToday();
    const anchor = new Date(today + 'T00:00:00Z'); // âncora UTC do dia BR, p/ aritmética estável
    const sow    = new Date(anchor); sow.setUTCDate(anchor.getUTCDate() - anchor.getUTCDay());
    const startOfWeekStr  = sow.toISOString().slice(0, 10);

    // Mês selecionado (YYYY-MM). Padrão: mês atual. Permite consultar meses anteriores.
    const monthKey = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : today.slice(0, 7);
    const [my, mm] = monthKey.split('-').map(Number);
    const startOfMonthStr = `${monthKey}-01`;
    const lastDayOfMonth  = new Date(Date.UTC(my, mm, 0)).toISOString().slice(0, 10); // dia 0 do mês seguinte
    const endOfMonthStr   = lastDayOfMonth < today ? lastDayOfMonth : today;          // não conta datas futuras
    const monthRange      = { gte: startOfMonthStr, lte: endOfMonthStr };

    const [todayAppts, weekAppts, monthAppts, totalClients, topServices] = await Promise.all([
      prisma.appointment.findMany({ where: { date: today }, include: APPOINTMENT_INCLUDE }),
      prisma.appointment.findMany({ where: { date: { gte: startOfWeekStr, lte: today }, status: { in: ['confirmed', 'completed'] } } }),
      prisma.appointment.findMany({ where: { date: monthRange, status: { in: ['confirmed', 'completed'] } } }),
      prisma.appointment.findMany({ select: { clientPhone: true, clientName: true } }),
      prisma.appointmentService.groupBy({
        by: ['serviceId'],
        _count: { serviceId: true },
        where: { appointment: { status: { in: ['confirmed', 'completed'] }, date: monthRange } },
        orderBy: { _count: { serviceId: 'desc' } },
        take: 5,
      }),
    ]);

    const sum = (arr) => Math.round(arr.reduce((s, a) => s + a.price, 0) * 100) / 100;
    const completed = (arr) => arr.filter((a) => a.status === 'completed');

    const servicesData   = await prisma.service.findMany({ select: { id: true, name: true } });
    const serviceMap     = Object.fromEntries(servicesData.map((s) => [s.id, s.name]));
    const topServicesNamed = topServices.map((s) => ({
      serviceId: s.serviceId,
      name: serviceMap[s.serviceId] || 'Desconhecido',
      count: s._count.serviceId,
    }));

    res.json({
      today:   { confirmed: todayAppts.filter((a) => a.status === 'confirmed').length, completed: completed(todayAppts).length, total: todayAppts.length, revenue: sum(completed(todayAppts)) },
      week:    { total: weekAppts.length,  revenue: sum(completed(weekAppts)) },
      month:   { total: monthAppts.length, revenue: sum(completed(monthAppts)), key: monthKey },
      totalUniqueClients: new Set(totalClients.map(clientKey)).size,
      topServices: topServicesNamed,
    });
  } catch (e) {
    console.error('[getStats]', e);
    res.status(500).json({ error: 'Erro ao buscar estatísticas' });
  }
};

// Análise de um mês para os gráficos do painel: faturamento por dia, últimos 6 meses,
// serviços, movimento por dia/horário, comparecimento e clientes novos x que voltaram.
exports.getAnalytics = async (req, res) => {
  try {
    const today    = brToday();
    const monthKey = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : today.slice(0, 7);
    const [y, m]   = monthKey.split('-').map(Number);
    const monthStart = `${monthKey}-01`;
    const monthEnd   = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    // 6 meses terminando no mês selecionado (o último é o próprio mês)
    const monthKeys = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(y, m - 6 + i, 1)).toISOString().slice(0, 7));

    const [appointments, completedHistory, hours] = await Promise.all([
      prisma.appointment.findMany({ where: { date: { gte: `${monthKeys[0]}-01`, lte: monthEnd } }, include: APPOINTMENT_INCLUDE }),
      prisma.appointment.findMany({ where: { status: 'completed' }, select: { clientPhone: true, clientName: true, date: true } }),
      prisma.businessHours.findMany(),
    ]);

    const round   = (v) => Math.round(v * 100) / 100;
    const inMonth = appointments.filter((a) => a.date >= monthStart && a.date <= monthEnd);
    const done    = inMonth.filter((a) => a.status === 'completed');

    // Faturamento por dia (só concluídos)
    const daily = Array.from({ length: Number(monthEnd.slice(8)) }, (_, i) => ({
      date: `${monthKey}-${String(i + 1).padStart(2, '0')}`, revenue: 0, count: 0,
    }));
    for (const a of done) {
      const d = daily[Number(a.date.slice(8)) - 1];
      d.revenue += a.price;
      d.count++;
    }
    daily.forEach((d) => { d.revenue = round(d.revenue); });

    const months = monthKeys.map((key) => {
      const list = appointments.filter((a) => a.status === 'completed' && a.date.startsWith(key));
      return { key, revenue: round(list.reduce((s, a) => s + a.price, 0)), count: list.length };
    });

    // Serviços concluídos no mês. Atendimento com vários serviços tem o valor dividido
    // proporcionalmente ao preço de cada um.
    const svcMap = {};
    for (const a of done) {
      const items = a.services.map((s) => s.service).filter(Boolean);
      const base  = items.reduce((s, sv) => s + sv.price, 0);
      for (const sv of items) {
        const e = svcMap[sv.id] || (svcMap[sv.id] = { name: sv.name.trim(), count: 0, revenue: 0 });
        e.count++;
        e.revenue += base > 0 ? a.price * (sv.price / base) : a.price / items.length;
      }
    }
    const services = Object.values(svcMap)
      .map((e) => ({ ...e, revenue: round(e.revenue) }))
      .sort((a, b) => b.revenue - a.revenue || b.count - a.count)
      .slice(0, 8);

    // Movimento por dia da semana x hora: tudo que ocupou a agenda (cancelados não contam)
    const busy = inMonth.filter((a) => a.status !== 'cancelled');
    const open = hours.filter((h) => h.isOpen);
    const daySet = new Set(open.map((h) => h.dayOfWeek));
    let hMin = open.length ? Math.min(...open.map((h) => Number(h.openTime.slice(0, 2)))) : 9;
    let hMax = open.length ? Math.max(...open.map((h) => Math.ceil(timeToMinutes(h.closeTime) / 60) - 1)) : 18;
    const cells = {};
    for (const a of busy) {
      const dow = new Date(a.date + 'T12:00:00').getDay();
      const hour = Number(a.time.slice(0, 2));
      daySet.add(dow);
      hMin = Math.min(hMin, hour);
      hMax = Math.max(hMax, hour);
      cells[`${dow}-${hour}`] = (cells[`${dow}-${hour}`] || 0) + 1;
    }
    const heatmap = {
      days: [...daySet].sort((a, b) => a - b),
      hours: Array.from({ length: hMax - hMin + 1 }, (_, i) => hMin + i),
      cells,
    };

    // Comparecimento até hoje (confirmados futuros ainda não aconteceram)
    const past = inMonth.filter((a) => a.date <= today);
    const status = {
      completed: past.filter((a) => a.status === 'completed').length,
      no_show:   past.filter((a) => a.status === 'no_show').length,
      cancelled: past.filter((a) => a.status === 'cancelled').length,
      pending:   past.filter((a) => a.status === 'confirmed').length,
    };

    // Clientes atendidos no mês; "novo" = primeira visita concluída da história foi neste mês
    const firstVisit = {};
    for (const a of completedHistory) {
      const k = clientKey(a);
      if (!firstVisit[k] || a.date < firstVisit[k]) firstVisit[k] = a.date;
    }
    const monthClients = new Set(done.map(clientKey));
    const newClients = [...monthClients].filter((k) => firstVisit[k] >= monthStart).length;

    // Comparação justa: no mês corrente, compara com o mesmo período do mês anterior
    // (ex.: 1 a 20/out x 1 a 20/set), não com o mês anterior inteiro
    const isCurrent = monthKey === today.slice(0, 7);
    const prevRevenue = isCurrent
      ? round(appointments
          .filter((a) => a.status === 'completed' && a.date.startsWith(monthKeys[4]) && a.date.slice(8) <= today.slice(8))
          .reduce((s, a) => s + a.price, 0))
      : months[4].revenue;

    res.json({
      month: monthKey,
      revenue: months[5].revenue,
      prevRevenue,
      prevIsPartial: isCurrent,
      completed: done.length,
      daily, months, services, heatmap, status,
      clients: { total: monthClients.size, new: newClients, returning: monthClients.size - newClients },
    });
  } catch (e) {
    console.error('[getAnalytics]', e);
    res.status(500).json({ error: 'Erro ao buscar análise do mês' });
  }
};

exports.getClients = async (req, res) => {
  const { search } = req.query;
  try {
    // Busca feita depois de normalizar: o telefone pode estar salvo formatado ou só com dígitos
    const appointments = await prisma.appointment.findMany({
      include: APPOINTMENT_INCLUDE,
      orderBy: [{ date: 'desc' }, { time: 'desc' }],
    });

    const clientMap = {};
    for (const appt of appointments) {
      const key = clientKey(appt);
      if (!clientMap[key]) {
        // Ordenado do mais recente → nome e telefone exibidos são os do último agendamento
        clientMap[key] = { id: key, clientName: appt.clientName, clientPhone: normalizePhone(appt.clientPhone), totalVisits: 0, totalSpent: 0, lastVisit: null, appointments: [] };
      }
      const c = clientMap[key];
      c.appointments.push(appt);
      if (appt.status === 'completed') {
        c.totalVisits++;
        c.totalSpent = Math.round((c.totalSpent + appt.price) * 100) / 100;
      }
      if (!c.lastVisit || appt.date > c.lastVisit) c.lastVisit = appt.date;
    }

    let clients = Object.values(clientMap);
    if (search) {
      const q = search.trim().toLowerCase();
      const digits = normalizePhone(search);
      clients = clients.filter((c) =>
        c.appointments.some((a) => a.clientName.toLowerCase().includes(q))
        || (digits && c.clientPhone.includes(digits))
      );
    }
    res.json(clients.sort((a, b) => (b.lastVisit > a.lastVisit ? 1 : -1)));
  } catch (e) {
    console.error('[getClients]', e);
    res.status(500).json({ error: 'Erro ao buscar clientes' });
  }
};

exports.updateAppointment = async (req, res) => {
  const id = parseInt(req.params.id);
  const { clientName, clientPhone, serviceIds, date, time, notes } = req.body;

  if (!clientName || !clientPhone || !Array.isArray(serviceIds) || serviceIds.length === 0 || !date || !time) {
    return res.status(400).json({ error: 'Dados incompletos' });
  }
  if (clientName.length > 120 || (notes && notes.length > 500)) {
    return res.status(400).json({ error: 'Texto muito longo' });
  }
  if (serviceIds.length > 20) {
    return res.status(400).json({ error: 'Serviços demais' });
  }
  if (!isValidBRPhone(clientPhone)) return res.status(400).json({ error: 'Telefone inválido. Use DDD + número (ex: (21) 98035-0062).' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Data inválida' });
  if (!/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Horário inválido' });

  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.appointment.findUnique({ where: { id }, select: { paymentStatus: true } });
      if (!current) throw { status: 404, error: 'Agendamento não encontrado' };

      const services = await tx.service.findMany({
        where: { id: { in: serviceIds.map(Number) }, active: true },
      });
      if (services.length !== serviceIds.length) {
        throw { status: 400, error: 'Um ou mais serviços não encontrados' };
      }

      const totalPrice    = Math.round(services.reduce((s, sv) => s + sv.price, 0) * 100) / 100;
      const totalDuration = services.reduce((s, sv) => s + sv.duration, 0);
      const startMin      = timeToMinutes(time);
      const endMin        = startMin + totalDuration;

      const dayOfWeek = new Date(date + 'T12:00:00').getDay();
      const bh = await tx.businessHours.findFirst({ where: { dayOfWeek } });
      if (bh && !bh.isOpen) throw { status: 409, error: 'Barbearia fechada neste dia' };
      if (bh && (startMin < timeToMinutes(bh.openTime) || endMin > timeToMinutes(bh.closeTime))) {
        throw { status: 409, error: 'Fora do horário de funcionamento' };
      }

      // Horário de almoço (12h–13h, seg a sex)
      const lunch = lunchBreak(dayOfWeek);
      if (lunch && startMin < lunch.end && endMin > lunch.start) {
        throw { status: 409, error: 'Horário de almoço (12h às 13h)' };
      }

      const dayBlock = await tx.dayBlock.findFirst({ where: { date } });
      if (dayBlock) {
        if (!dayBlock.startTime) throw { status: 409, error: 'Dia bloqueado na agenda' };
        if (startMin < timeToMinutes(dayBlock.endTime) && endMin > timeToMinutes(dayBlock.startTime)) {
          throw { status: 409, error: 'Horário bloqueado na agenda' };
        }
      }

      // Conflito com outros agendamentos — exclui o próprio
      const existing = await tx.appointment.findMany({
        where: { date, status: { in: ['confirmed', 'completed'] }, id: { not: id } },
        select: { time: true, totalDuration: true },
      });
      for (const appt of existing) {
        const aStart = timeToMinutes(appt.time);
        const aEnd   = aStart + (appt.totalDuration || 30);
        if (startMin < aEnd && endMin > aStart) {
          throw { status: 409, error: 'Horário já ocupado' };
        }
      }

      await tx.appointmentService.deleteMany({ where: { appointmentId: id } });

      return tx.appointment.update({
        where: { id },
        data: {
          clientName,
          clientPhone: normalizePhone(clientPhone),
          date,
          time,
          notes: notes || '',
          price: totalPrice,
          totalDuration,
          // Ainda não pago: o Pix passa a cobrar o valor novo. Já informado: mantém o que foi pago.
          ...(current.paymentStatus === 'pending' ? { paymentAmount: totalPrice } : {}),
          services: { create: serviceIds.map((sid) => ({ serviceId: Number(sid) })) },
        },
        include: APPOINTMENT_INCLUDE,
      });
    });

    audit(req, 'appointment.update', { id });
    res.json(result);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.error });
    console.error('[updateAppointment]', e);
    res.status(500).json({ error: 'Erro ao atualizar agendamento' });
  }
};

// Rota pública — cliente avisa "já paguei" (sem token). Mesma prova de posse do cancelamento:
// id + telefone do agendamento. Só marca como informado; a conferência é do Ryann, pelo
// comprovante no WhatsApp. Repetir não dá erro (o cliente pode tocar de novo para reabrir o WhatsApp).
exports.informPaymentPublic = async (req, res) => {
  const id = parseInt(req.params.id);
  if (Number.isNaN(id)) return res.status(400).json({ error: 'Identificador inválido' });

  const { phone } = req.body || {};
  if (!phone || typeof phone !== 'string') {
    return res.status(400).json({ error: 'Telefone é obrigatório' });
  }

  try {
    const appt = await prisma.appointment.findUnique({ where: { id }, include: APPOINTMENT_INCLUDE });
    if (!appt || normalizePhone(appt.clientPhone) !== normalizePhone(phone)) {
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    if (appt.paymentStatus === 'informed') return res.json(appt);
    if (appt.paymentStatus !== 'pending' || appt.status !== 'confirmed') {
      return res.status(400).json({ error: 'Este agendamento não está aguardando pagamento' });
    }
    const updated = await prisma.appointment.update({
      where: { id },
      data: { paymentStatus: 'informed', paymentInformedAt: new Date() },
      include: APPOINTMENT_INCLUDE,
    });
    audit(req, 'appointment.paymentInformed', { id });
    res.json(updated);
  } catch (e) {
    console.error('[informPaymentPublic]', e);
    res.status(500).json({ error: 'Erro ao registrar pagamento' });
  }
};

// Rota pública — cliente cancela o próprio agendamento (sem token).
// Exige o telefone do agendamento como prova de posse (evita cancelamento em massa por id sequencial).
exports.cancelAppointmentPublic = async (req, res) => {
  const id = parseInt(req.params.id);
  if (Number.isNaN(id)) return res.status(400).json({ error: 'Identificador inválido' });

  const { phone } = req.body || {};
  if (!phone || typeof phone !== 'string') {
    return res.status(400).json({ error: 'Telefone é obrigatório para cancelar' });
  }

  try {
    const appt = await prisma.appointment.findUnique({ where: { id } });
    // Mesma resposta para "não existe" e "telefone não confere" — não revela existência de id
    if (!appt || normalizePhone(appt.clientPhone) !== normalizePhone(phone)) {
      return res.status(404).json({ error: 'Agendamento não encontrado' });
    }
    if (appt.status !== 'confirmed') {
      return res.status(400).json({ error: 'Apenas agendamentos confirmados podem ser cancelados' });
    }
    const updated = await prisma.appointment.update({
      where: { id },
      data: { status: 'cancelled' },
    });
    res.json(updated);
  } catch (e) {
    console.error('[cancelAppointmentPublic]', e);
    res.status(500).json({ error: 'Erro ao cancelar agendamento' });
  }
};
