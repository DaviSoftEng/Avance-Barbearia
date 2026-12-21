// Calcula os horários ocupados por clientes fixos numa DATA específica, já considerando
// as exceções da semana (adiantamento/remarcação ou cancelamento). Cada fixo dura 30 min.
//
// Regra:
//  - fixo do dia da semana ocupa o horário, EXCETO se houver exceção (move/cancel) com
//    originalDate == data → nesse caso o horário VAGA naquela semana;
//  - exceção do tipo "move" cujo newDate == data adiciona o fixo no novo horário, EXCETO se o
//    fixo já virou atendimento (confirmed/completed) nessa data: aí o atendimento já ocupa o
//    horário certo, e a exceção (que pode ter ficado para trás se o atendimento foi editado
//    para outro horário) não pode travar um horário livre.
//
// `db` pode ser o prisma client ou um tx de transação (mesma API).

function timeToMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

async function recurringOccupied(db, date) {
  const dayOfWeek = new Date(date + 'T12:00:00').getDay();
  const blocks = await db.recurringBlock.findMany({ where: { dayOfWeek } });
  const exceptions = await db.recurringException.findMany({
    where: { OR: [{ originalDate: date }, { newDate: date }] },
  });

  const vacated = new Set(
    exceptions.filter((e) => e.originalDate === date).map((e) => e.recurringBlockId)
  );

  const occupied = [];
  for (const b of blocks) {
    if (vacated.has(b.id)) continue; // adiantado/cancelado nesta semana → vaga
    const s = timeToMinutes(b.time);
    occupied.push({ start: s, end: s + 30 });
  }
  const realized = await db.appointment.findMany({
    where: { date, recurringBlockId: { not: null }, status: { in: ['confirmed', 'completed'] } },
    select: { recurringBlockId: true },
  });
  const realizedIds = new Set(realized.map((a) => a.recurringBlockId));

  for (const e of exceptions) {
    if (e.type === 'move' && e.newDate === date && e.newTime && !realizedIds.has(e.recurringBlockId)) {
      const s = timeToMinutes(e.newTime);
      occupied.push({ start: s, end: s + 30 });
    }
  }
  return occupied;
}

module.exports = { recurringOccupied };
