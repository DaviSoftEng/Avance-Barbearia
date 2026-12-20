import { useState, useEffect, useCallback, Fragment } from 'react';
import { useAuth } from '../context/AuthContext';
import {
  getAppointments, updateAppointmentStatus, updateAppointment, cancelAppointment, deleteAppointment,
  getStats, getAnalytics, getClients,
  getAllServices, createService, updateService, deleteService, uploadServiceImage,
  getRecurringBlocks, createRecurringBlock, updateRecurringBlock, deleteRecurringBlock, completeRecurring,
  getRecurringExceptions, createRecurringException, deleteRecurringException,
  getBusinessHours, updateBusinessHours, getDayBlocks, createDayBlock, deleteDayBlock,
  getBookingSettings, updateBookingSettings, getPixSettings, updatePixSettings,
} from '../services/api';
import { mediaUrl } from '../services/api';
import { maskPhone, formatPhone, isValidBRPhone } from '../utils/phone';
import { whatsappUrl } from '../utils/whatsapp';
import { ColumnChart, BarList, StatusBar, Heatmap, DataTable } from '../components/Charts';

const DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const DAYS_FULL = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const STATUS_CONFIG = {
  confirmed: { label: 'Confirmado',        color: 'text-blue-400',   bg: 'bg-blue-900/30 border-blue-800/50' },
  completed: { label: 'Concluído',         color: 'text-green-400',  bg: 'bg-green-900/30 border-green-800/50' },
  no_show:   { label: 'Não compareceu',    color: 'text-yellow-400', bg: 'bg-yellow-900/20 border-yellow-800/40' },
  cancelled: { label: 'Cancelado',         color: 'text-red-400',    bg: 'bg-red-900/20 border-red-800/40' },
};

function apptServiceNames(a) {
  return a.services?.map((as) => as.service?.name).filter(Boolean).join(' + ') || '—';
}
// Serviços de um cliente fixo (nomes) e valor somado
function fixoServiceNames(block) {
  return block?.services?.map((s) => s.service?.name).filter(Boolean).join(' + ') || '';
}
function fixoValue(block) {
  return (block?.services || []).reduce((s, x) => s + (x.service?.price || 0), 0);
}

function fmt(date) {
  return new Date(date + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
function fmtCurrency(v) {
  return `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
// "2026-07" → "julho de 2026"
function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
}
// "2026-07" → "jul"
function monthShort(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
}
// "2026-07-14" → "14/07"
function fmtDayMonth(date) {
  return `${date.slice(8)}/${date.slice(5, 7)}`;
}
// Valor compacto para eixos e rótulos de gráfico: 850 → "R$ 850", 1250 → "R$ 1,3 mil"
function moneyShort(v) {
  return v >= 1000
    ? `R$ ${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`
    : `R$ ${Math.round(v)}`;
}
// Últimos N meses (YYYY-MM), do atual para trás
function lastMonths(currentKey, n) {
  const [cy, cm] = currentKey.split('-').map(Number);
  const out = [];
  for (let i = 0; i < n; i++) {
    let y = cy, m = cm - i;
    while (m <= 0) { m += 12; y -= 1; }
    out.push(`${y}-${String(m).padStart(2, '0')}`);
  }
  return out;
}
// Horário "HH:MM" → minutos do dia
function toMin(t) {
  const [h, m] = (t || '0:0').split(':').map(Number);
  return h * 60 + m;
}
// Soma minutos a um horário "HH:MM" e devolve "HH:MM"
function addMin(t, mins) {
  const tot = toMin(t) + (mins || 0);
  const h = Math.floor(tot / 60) % 24;
  const m = tot % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
// Duração legível: 90 → "1h 30min", 45 → "45min"
function durLabel(mins) {
  const h = Math.floor((mins || 0) / 60);
  const m = (mins || 0) % 60;
  return h ? `${h}h${m ? ` ${m}min` : ''}` : `${m}min`;
}
// Data local em YYYY-MM-DD (sem conversão para UTC)
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// "Hoje" no fuso do Brasil, independente do fuso do navegador
function todayBR() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}
function getWeekDates(base) {
  const d = new Date(base + 'T12:00:00');
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  return Array.from({ length: 7 }, (_, i) => {
    const dd = new Date(d);
    dd.setDate(d.getDate() + i);
    return ymd(dd);
  });
}
// Próximo sábado a partir de "base" (se já é sábado, devolve o próprio). 6 = sábado.
function saturdayOnOrAfter(base) {
  const d = new Date(base + 'T12:00:00');
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
  return ymd(d);
}

export default function Admin() {
  const { user, signOut } = useAuth();
  const [tab, setTab] = useState('dashboard');

  return (
    <div className="min-h-screen bg-[#0A0A0A]">
      {/* Header */}
      <div className="border-b border-[#141414] px-6 py-4 flex items-center justify-between sticky top-[73px] bg-[#0A0A0A] z-10">
        <div className="flex items-center gap-3">
          <img
            src="/barbeiro.png"
            alt={user?.name || 'Barbeiro'}
            className="w-8 h-8 rounded-full object-cover object-top bg-blue-600"
          />
          <div>
            <p className="text-white text-sm font-medium">{user?.name}</p>
            <p className="text-[#444] text-xs">Painel de controle</p>
          </div>
        </div>
        <button onClick={signOut} className="text-[#444] hover:text-red-400 text-xs transition-colors">
          Sair
        </button>
      </div>

      {/* Tabs */}
      <div className="border-b border-[#141414] px-6 flex gap-1 overflow-x-auto sticky top-[133px] bg-[#0A0A0A] z-10">
        {[
          { key: 'dashboard', label: 'Dashboard' },
          { key: 'agenda',    label: 'Agenda' },
          { key: 'clientes',  label: 'Clientes' },
          { key: 'servicos',  label: 'Serviços' },
          { key: 'config',    label: 'Configurações' },
        ].map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-all ${
              tab === t.key ? 'border-blue-500 text-white' : 'border-transparent text-[#555] hover:text-[#888]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="px-6 py-8 max-w-6xl mx-auto">
        {tab === 'dashboard' && <TabDashboard />}
        {tab === 'agenda'    && <TabAgenda />}
        {tab === 'clientes'  && <TabClientes />}
        {tab === 'servicos'  && <TabServicos />}
        {tab === 'config'    && <TabConfig />}
      </div>
    </div>
  );
}

/* ─────────────────── DASHBOARD ─────────────────── */
function TabDashboard() {
  const currentMonth = todayBR().slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const [stats, setStats] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [todayAppts, setTodayAppts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statsLoading, setStatsLoading] = useState(false);
  const [error, setError] = useState('');

  // Hoje e semana — carrega uma vez
  useEffect(() => {
    Promise.all([getAppointments({ date: todayBR() }), getStats()])
      .then(([a, s]) => { setTodayAppts(a.data); setStats(s.data); })
      .catch(() => setError('Erro ao carregar dados. Verifique a conexão com o servidor.'));
  }, []);

  // Análise do mês — recarrega ao trocar o mês (mantém os gráficos esmaecidos enquanto carrega)
  useEffect(() => {
    setStatsLoading(true);
    getAnalytics(month)
      .then((r) => setAnalytics(r.data))
      .catch(() => setError('Erro ao carregar dados. Verifique a conexão com o servidor.'))
      .finally(() => { setLoading(false); setStatsLoading(false); });
  }, [month]);

  if (loading) return <Spinner />;
  if (error) return <div className="card p-6 text-red-400 text-sm">{error}</div>;

  const todayStr = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
  const monthOptions = lastMonths(currentMonth, 18);
  const isCurrentMonth = month === currentMonth;

  const a = analytics;
  const delta = a.prevRevenue > 0 ? Math.round(((a.revenue - a.prevRevenue) / a.prevRevenue) * 100) : null;
  const attended = a.status.completed + a.status.no_show;
  const showRate = attended ? Math.round((a.status.completed / attended) * 100) : null;
  const bestDay = a.daily.reduce((best, d) => (d.revenue > best.revenue ? d : best), a.daily[0]);
  const busyTotal = Object.values(a.heatmap.cells).reduce((s, n) => s + n, 0);

  return (
    <div className="space-y-8">
      <div>
        <p className="text-[#444] text-sm capitalize">{todayStr}</p>
        <h1 className="text-2xl font-bold text-white mt-1">Visão geral</h1>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="Confirmados hoje"  value={stats?.today.confirmed ?? 0}       sub="agendamentos"   color="blue" />
        <KpiCard title="Concluídos hoje"   value={stats?.today.completed ?? 0}       sub="atendimentos"   color="green" />
        <KpiCard title="Faturado hoje"     value={fmtCurrency(stats?.today.revenue)} sub={`semana: ${fmtCurrency(stats?.week.revenue)}`} color="blue" />
        <KpiCard title="Clientes únicos"   value={stats?.totalUniqueClients ?? 0}    sub="no total"       color="gray" />
      </div>

      {/* Filtro do mês: uma linha acima de tudo que ele afeta */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-white text-lg font-semibold">Análise do mês</h2>
        <select
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          className="bg-[#111] border border-[#333] text-white text-base sm:text-sm rounded-lg px-3 py-2 capitalize focus:outline-none focus:border-blue-500"
        >
          {monthOptions.map((m) => (
            <option key={m} value={m}>{monthLabel(m)}</option>
          ))}
        </select>
      </div>

      <div className={`space-y-6 transition-opacity ${statsLoading ? 'opacity-50 pointer-events-none' : ''}`}>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <KpiCard
            title="Faturado no mês" value={fmtCurrency(a.revenue)} delta={delta} color="blue"
            sub={delta === null ? 'sem mês anterior p/ comparar' : a.prevIsPartial ? 'vs mesmo período do mês anterior' : 'vs mês anterior'}
          />
          <KpiCard title="Atendimentos" value={a.completed} sub={isCurrentMonth ? 'concluídos até hoje' : 'concluídos no mês'} color="gray" />
          <KpiCard title="Clientes atendidos" value={a.clients.total} sub={`${a.clients.new} novo${a.clients.new !== 1 ? 's' : ''} · ${a.clients.returning} voltaram`} color="gray" />
          <KpiCard title="Comparecimento" value={showRate === null ? '—' : `${showRate}%`} sub={`${a.status.no_show} falta${a.status.no_show !== 1 ? 's' : ''} · sem contar cancelados`} color="green" />
        </div>

        <ChartCard
          title="Faturamento por dia"
          sub={bestDay.revenue > 0 ? `Melhor dia: ${fmtDayMonth(bestDay.date)} · ${fmtCurrency(bestDay.revenue)}` : 'Nenhum atendimento concluído neste mês.'}
        >
          <ColumnChart
            ariaLabel="Faturamento por dia do mês"
            data={a.daily.map((d) => {
              const day = Number(d.date.slice(8));
              return {
                key: d.date, value: d.revenue,
                axisLabel: day === 1 || day % 5 === 0 ? String(day) : '',
                tipValue: fmtCurrency(d.revenue),
                tipLabel: `${fmtDayMonth(d.date)} · ${d.count} atendimento${d.count !== 1 ? 's' : ''}`,
              };
            })}
            labelKeys={bestDay.revenue > 0 ? [bestDay.date] : []}
            format={moneyShort}
          />
          <DataTable
            columns={['Dia', 'Atendimentos', 'Faturado']}
            rows={a.daily.filter((d) => d.count > 0).map((d) => [fmtDayMonth(d.date), d.count, fmtCurrency(d.revenue)])}
          />
        </ChartCard>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <ChartCard title="Últimos 6 meses" sub="Faturamento em concluídos · mês selecionado em destaque">
            <ColumnChart
              ariaLabel="Faturamento dos últimos 6 meses"
              data={a.months.map((m) => ({
                key: m.key, value: m.revenue, axisLabel: monthShort(m.key),
                tipValue: fmtCurrency(m.revenue),
                tipLabel: `${monthLabel(m.key)} · ${m.count} atendimentos`,
              }))}
              highlight={month}
              labelKeys={[month]}
              format={moneyShort}
            />
            <DataTable columns={['Mês', 'Atendimentos', 'Faturado']} rows={a.months.map((m) => [monthLabel(m.key), m.count, fmtCurrency(m.revenue)])} />
          </ChartCard>

          <ChartCard title="Comparecimento" sub="Agendamentos até hoje neste mês">
            <StatusBar counts={a.status} />
            {a.status.pending > 0 && (
              <p className="text-[#555] text-xs mt-4">&quot;Sem marcar&quot; são horários que já passaram e continuam como confirmados — marque como concluído ou faltou na Agenda.</p>
            )}
          </ChartCard>

          <ChartCard title="Serviços que mais faturam" sub="Concluídos no mês · quantidade ao lado">
            {a.services.length === 0
              ? <p className="text-[#555] text-sm">Nenhum serviço concluído neste mês.</p>
              : <BarList data={a.services.map((s) => ({ key: s.name, label: s.name, value: s.revenue, count: s.count }))} format={fmtCurrency} sub={(d) => `${d.count}x`} />}
            <DataTable columns={['Serviço', 'Qtd.', 'Faturado']} rows={a.services.map((s) => [s.name, s.count, fmtCurrency(s.revenue)])} />
          </ChartCard>

          <ChartCard title="Movimento por dia e horário" sub="Agendamentos do mês, sem cancelados · mais claro = mais cheio">
            {busyTotal === 0
              ? <p className="text-[#555] text-sm">Nenhum agendamento neste mês.</p>
              : <Heatmap days={a.heatmap.days} hours={a.heatmap.hours} cells={a.heatmap.cells} />}
            <DataTable
              columns={['Dia', 'Horário', 'Agendamentos']}
              rows={Object.entries(a.heatmap.cells)
                .map(([k, n]) => { const [d, h] = k.split('-').map(Number); return [d, h, n]; })
                .sort((x, y) => y[2] - x[2])
                .map(([d, h, n]) => [DAYS_FULL[d], `${String(h).padStart(2, '0')}h`, n])}
            />
          </ChartCard>
        </div>
      </div>

      <div className="card p-5">
        <h3 className="text-white text-sm font-semibold mb-4">Agenda de hoje</h3>
        {todayAppts.length === 0 && <p className="text-[#444] text-sm">Nenhum agendamento hoje.</p>}
        <div className="space-y-2 max-h-72 overflow-y-auto">
          {todayAppts.map((a) => (
            <div key={a.id} className={`flex items-center justify-between px-3 py-2 rounded-lg border ${STATUS_CONFIG[a.status]?.bg}`}>
              <div>
                <p className="text-white text-sm font-medium">{a.time} · {a.clientName}</p>
                <p className="text-[#555] text-xs">{apptServiceNames(a)}</p>
              </div>
              <span className={`text-xs ${STATUS_CONFIG[a.status]?.color}`}>{STATUS_CONFIG[a.status]?.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ChartCard({ title, sub, children }) {
  return (
    <div className="card p-5">
      <h3 className="text-white text-sm font-semibold">{title}</h3>
      {sub && <p className="text-[#555] text-xs mt-0.5">{sub}</p>}
      <div className="mt-4">{children}</div>
    </div>
  );
}

/* ─────────────────── AGENDA ─────────────────── */
function TabAgenda() {
  const today = todayBR();
  const [weekBase, setWeekBase] = useState(today);
  const [weekDates, setWeekDates] = useState(getWeekDates(today));
  const [appointments, setAppointments] = useState([]);
  const [recurring, setRecurring] = useState([]);
  const [exceptions, setExceptions] = useState([]);
  const [selectedDate, setSelectedDate] = useState(today);
  const [view, setView] = useState('day');
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([getAppointments(), getRecurringBlocks(), getRecurringExceptions()])
      .then(([a, r, e]) => { setAppointments(a.data); setRecurring(r.data); setExceptions(e.data); })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setWeekDates(getWeekDates(weekBase)); }, [weekBase]);

  const shiftWeek = (dir) => {
    const d = new Date(weekBase + 'T12:00:00');
    d.setDate(d.getDate() + dir * 7);
    setWeekBase(ymd(d));
  };

  const apptsByDate = {};
  appointments.forEach((a) => {
    if (!apptsByDate[a.date]) apptsByDate[a.date] = [];
    apptsByDate[a.date].push(a);
  });

  const handleStatusChange = async (id, status) => {
    await updateAppointmentStatus(id, status);
    load();
  };
  const handleDelete = async (id) => {
    if (!confirm('Excluir este agendamento permanentemente?')) return;
    await deleteAppointment(id);
    load();
  };

  const dayAppts = (apptsByDate[selectedDate] || []).sort((a, b) => a.time.localeCompare(b.time));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-white">Agenda</h2>
        <div className="flex gap-2">
          <button onClick={() => setView('day')} className={`px-3 py-1.5 rounded-lg text-xs transition-all ${view === 'day' ? 'bg-blue-600 text-white' : 'bg-[#111] text-[#555] border border-[#1E1E1E]'}`}>Dia</button>
          <button onClick={() => setView('week')} className={`px-3 py-1.5 rounded-lg text-xs transition-all ${view === 'week' ? 'bg-blue-600 text-white' : 'bg-[#111] text-[#555] border border-[#1E1E1E]'}`}>Semana</button>
        </div>
      </div>

      {/* Week strip */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <button onClick={() => shiftWeek(-1)} className="text-[#555] hover:text-white text-xl px-2">‹</button>
          <p className="text-[#555] text-xs">{fmt(weekDates[0])} — {fmt(weekDates[6])}</p>
          <button onClick={() => shiftWeek(1)} className="text-[#555] hover:text-white text-xl px-2">›</button>
        </div>
        <div className="grid grid-cols-7 gap-1">
          {weekDates.map((date, i) => {
            const count = apptsByDate[date]?.filter((a) => a.status !== 'cancelled').length || 0;
            const isToday = date === today;
            const isSelected = date === selectedDate;
            return (
              <button
                key={date}
                onClick={() => { setSelectedDate(date); setView('day'); }}
                className={`flex flex-col items-center py-2 px-1 rounded-xl transition-all ${
                  isSelected ? 'bg-blue-600' : isToday ? 'bg-[#0d1117] border border-blue-900' : 'hover:bg-[#141414]'
                }`}
              >
                <span className={`text-xs ${isSelected ? 'text-blue-200' : 'text-[#555]'}`}>{DAYS[i]}</span>
                <span className={`text-sm font-bold mt-0.5 ${isSelected ? 'text-white' : isToday ? 'text-blue-400' : 'text-[#888]'}`}>
                  {new Date(date + 'T12:00:00').getDate()}
                </span>
                {count > 0 && (
                  <span className={`text-[10px] mt-0.5 font-medium ${isSelected ? 'text-blue-200' : 'text-blue-500'}`}>{count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {view === 'week'
        ? <WeekView weekDates={weekDates} apptsByDate={apptsByDate} onStatusChange={handleStatusChange} onDelete={handleDelete} />
        : <DayView date={selectedDate} appointments={dayAppts} recurring={recurring} exceptions={exceptions} loading={loading} onStatusChange={handleStatusChange} onDelete={handleDelete} onReload={load} />
      }
    </div>
  );
}

function WeekView({ weekDates, apptsByDate, onStatusChange, onDelete }) {
  return (
    <div className="-mx-6 px-6 overflow-x-auto sm:mx-0 sm:px-0 sm:overflow-visible no-scrollbar">
    <div className="grid grid-cols-7 gap-2 min-w-[620px] sm:min-w-0">
      {weekDates.map((date, i) => {
        const appts = (apptsByDate[date] || []).filter((a) => a.status !== 'cancelled').sort((a, b) => a.time.localeCompare(b.time));
        return (
          <div key={date} className="card p-2 min-h-24">
            <p className="text-[#555] text-xs text-center">{DAYS[i]}</p>
            <p className="text-[#777] text-xs text-center mb-2">{new Date(date + 'T12:00:00').getDate()}</p>
            <div className="space-y-1">
              {appts.map((a) => (
                <div key={a.id} className={`px-1.5 py-1 rounded text-[10px] border ${STATUS_CONFIG[a.status]?.bg}`}>
                  <p className="text-white font-medium">{a.time}</p>
                  <p className="text-[#aaa] truncate">{a.clientName}</p>
                </div>
              ))}
              {appts.length === 0 && <p className="text-[#2a2a2a] text-[10px] text-center mt-2">—</p>}
            </div>
          </div>
        );
      })}
    </div>
    </div>
  );
}

function DayView({ date, appointments, recurring = [], exceptions = [], loading, onStatusChange, onDelete, onReload }) {
  const [editingAppt, setEditingAppt] = useState(null);
  const [movingFixo, setMovingFixo] = useState(null);
  const dateLabel = date
    ? new Date(date + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })
    : '';

  // Clientes fixos que aparecem NESTE dia, já considerando as exceções da semana.
  // Um fixo já registrado (virou atendimento concluído) sai daqui e aparece na linha do tempo.
  const dow = date ? new Date(date + 'T12:00:00').getDay() : -1;
  const exForDate = exceptions.filter((e) => e.originalDate === date);
  const realizedBlockIds = new Set(appointments.filter((a) => a.recurringBlockId).map((a) => a.recurringBlockId));
  const fixoRows = [];
  recurring.filter((r) => r.dayOfWeek === dow).forEach((b) => {
    if (realizedBlockIds.has(b.id)) return; // já registrado nesta data
    const ex = exForDate.find((e) => e.recurringBlockId === b.id);
    if (!ex) fixoRows.push({ kind: 'fixo', time: b.time, block: b });
    else if (ex.type === 'move') fixoRows.push({ kind: 'moved-away', time: b.time, block: b, ex });
    else fixoRows.push({ kind: 'cancelled', time: b.time, block: b, ex });
  });
  exceptions.filter((e) => e.type === 'move' && e.newDate === date).forEach((ex) => {
    if (realizedBlockIds.has(ex.recurringBlockId)) return;
    fixoRows.push({ kind: 'moved-in', time: ex.newTime, block: ex.recurringBlock, ex });
  });
  fixoRows.sort((a, b) => (a.time || '').localeCompare(b.time || ''));

  const cancelWeek = async (block) => {
    if (!confirm(`Cancelar ${block.clientName} nesta semana? O horário ficará livre (ele continua fixo nas próximas semanas).`)) return;
    await createRecurringException(block.id, { originalDate: date, type: 'cancel' });
    onReload();
  };
  const undoException = async (exId) => { await deleteRecurringException(exId); onReload(); };
  const completeFixo = async (row) => {
    try {
      await completeRecurring(row.block.id, { date, time: row.time });
      onReload();
    } catch (e) {
      alert(e.response?.data?.error || 'Erro ao registrar atendimento.');
    }
  };

  if (loading) return <Spinner />;

  // Cancelados ficam fora da linha do tempo (não ocupam horário)
  const active = appointments.filter((a) => a.status !== 'cancelled');
  const cancelled = appointments.filter((a) => a.status === 'cancelled');

  const revenue = active
    .filter((a) => a.status === 'confirmed' || a.status === 'completed')
    .reduce((s, a) => s + a.price, 0);

  return (
    <div className="space-y-4">
      <p className="text-[#555] text-sm capitalize">{dateLabel}</p>

      {/* Resumo do dia */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <MiniStat label="Clientes"    value={active.length} />
        <MiniStat label="Confirmados" value={active.filter((a) => a.status === 'confirmed').length} color="blue" />
        <MiniStat label="Concluídos"  value={active.filter((a) => a.status === 'completed').length} color="green" />
        <MiniStat label="Previsto"    value={fmtCurrency(revenue)} color="blue" />
      </div>

      {appointments.length === 0 && fixoRows.length === 0 && (
        <div className="card p-10 text-center">
          <p className="text-[#333] text-sm">Nenhum agendamento neste dia.</p>
        </div>
      )}

      {/* Clientes fixos do dia */}
      {fixoRows.length > 0 && (
        <div className="pt-1">
          <p className="text-[#444] text-xs mb-2">Clientes fixos</p>
          <div className="space-y-2">
            {fixoRows.map((row, i) => (
              <FixoRow
                key={`${row.kind}-${row.block?.id}-${i}`}
                row={row}
                onMove={() => setMovingFixo(row.block)}
                onCancel={() => cancelWeek(row.block)}
                onUndo={() => undoException(row.ex.id)}
                onComplete={() => completeFixo(row)}
              />
            ))}
          </div>
        </div>
      )}

      {/* Linha do tempo */}
      <div className="space-y-2">
        {active.map((a, idx) => {
          const prev = active[idx - 1];
          const prevEnd = prev ? addMin(prev.time, prev.totalDuration || 0) : null;
          const gapMin = prev ? toMin(a.time) - toMin(prevEnd) : 0;
          return (
            <Fragment key={a.id}>
              {gapMin > 0 && <FreeGap mins={gapMin} from={prevEnd} to={a.time} />}
              <ApptRow a={a} onEdit={() => setEditingAppt(a)} onStatusChange={onStatusChange} onDelete={onDelete} />
            </Fragment>
          );
        })}
      </div>

      {/* Cancelados */}
      {cancelled.length > 0 && (
        <div className="pt-2">
          <p className="text-[#444] text-xs mb-2">Cancelados ({cancelled.length})</p>
          <div className="space-y-2">
            {cancelled.map((a) => (
              <div key={a.id} className="flex items-center justify-between px-4 py-2.5 bg-[#0d0d0d] border border-[#161616] rounded-xl">
                <span className="text-[#555] text-sm line-through truncate">{a.time} · {a.clientName} · {apptServiceNames(a)}</span>
                {a.paymentStatus === 'informed' && (
                  <span className="ml-2 shrink-0"><PaymentBadge a={a} /></span>
                )}
                <button onClick={() => onDelete(a.id)} className="text-[#333] hover:text-red-400 text-xs ml-3 shrink-0 transition-colors">Excluir</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {editingAppt && (
        <EditModal
          appointment={editingAppt}
          onClose={() => setEditingAppt(null)}
          onSaved={() => { setEditingAppt(null); onReload(); }}
        />
      )}

      {movingFixo && (
        <MoveFixoModal
          block={movingFixo}
          originalDate={date}
          onClose={() => setMovingFixo(null)}
          onSaved={() => { setMovingFixo(null); onReload(); }}
        />
      )}
    </div>
  );
}

// Linha de um cliente fixo na agenda do dia (com ações de concluir/adiantar/cancelar/desfazer)
function FixoRow({ row, onMove, onCancel, onUndo, onComplete }) {
  const { kind, time, block, ex } = row;
  const serviceNames = fixoServiceNames(block);
  const value = fixoValue(block);

  if (kind === 'moved-away') {
    return (
      <div className="flex items-center justify-between px-4 py-2.5 bg-[#0d0d0d] border border-[#161616] rounded-xl">
        <span className="text-[#555] text-sm truncate">
          <span className="line-through">{time} · {block.clientName}</span>
          <span className="text-[#666] no-underline"> → adiantado p/ {fmt(ex.newDate)} às {ex.newTime}</span>
        </span>
        <button onClick={onUndo} className="text-[#444] hover:text-blue-400 text-xs ml-3 shrink-0 transition-colors">Desfazer</button>
      </div>
    );
  }
  if (kind === 'cancelled') {
    return (
      <div className="flex items-center justify-between px-4 py-2.5 bg-[#0d0d0d] border border-[#161616] rounded-xl">
        <span className="text-[#555] text-sm truncate line-through">{time} · {block.clientName} · cancelado nesta semana</span>
        <button onClick={onUndo} className="text-[#444] hover:text-blue-400 text-xs ml-3 shrink-0 transition-colors">Reativar</button>
      </div>
    );
  }

  const movedIn = kind === 'moved-in';
  return (
    <div className={`card border p-4 ${movedIn ? 'bg-blue-950/20 border-blue-900/40' : 'bg-[#0d0d0d] border-[#161616]'}`}>
      <div className="flex gap-4">
        <div className="flex flex-col items-center w-16 shrink-0">
          <span className="text-white text-lg font-bold leading-tight">{time}</span>
          <span className="text-[#555] text-[11px]">30min</span>
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <p className="text-white font-semibold truncate">{block.clientName}</p>
            <span className="text-[11px] px-2 py-0.5 rounded-full border shrink-0 border-purple-800/50 bg-purple-900/20 text-purple-300">Fixo</span>
          </div>
          {movedIn
            ? <p className="text-blue-300/80 text-xs mt-0.5">Adiantado de {fmt(ex.originalDate)}</p>
            : <p className="text-[#666] text-xs mt-0.5">Cliente fixo desta semana</p>}

          <div className="flex items-center gap-3 mt-1.5 flex-wrap">
            {serviceNames
              ? <span className="text-[#888] text-sm">{serviceNames} · <span className="text-blue-400 font-semibold">{fmtCurrency(value)}</span></span>
              : <span className="text-yellow-500/80 text-xs">Sem serviço definido — configure em Configurações</span>}
          </div>

          <div className="flex flex-wrap gap-2 mt-3">
            <ActionBtn color="green" onClick={onComplete}>Concluído</ActionBtn>
            {movedIn ? (
              <ActionBtn color="blue" onClick={onUndo}>Desfazer adiantamento</ActionBtn>
            ) : (
              <>
                <ActionBtn color="blue" onClick={onMove}>Adiantar / Remarcar</ActionBtn>
                <ActionBtn color="red" onClick={onCancel}>Cancelar esta semana</ActionBtn>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// Modal para adiantar/remarcar um cliente fixo dentro da mesma semana
function MoveFixoModal({ block, originalDate, onClose, onSaved }) {
  const weekDates = getWeekDates(originalDate); // Dom..Sáb da semana
  const [newDate, setNewDate] = useState(originalDate);
  const [newTime, setNewTime] = useState(block.time);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async (e) => {
    e.preventDefault();
    setSaving(true); setError('');
    try {
      await createRecurringException(block.id, { originalDate, type: 'move', newDate, newTime });
      onSaved();
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao remarcar');
    } finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-end sm:items-center justify-center px-4">
      <div className="bg-[#0d0d0d] border border-[#1E1E1E] rounded-t-2xl sm:rounded-2xl w-full max-w-md">
        <div className="px-5 py-4 border-b border-[#1a1a1a] flex items-center justify-between">
          <div>
            <h3 className="text-white font-semibold text-sm">Adiantar / Remarcar</h3>
            <p className="text-[#444] text-xs">{block.clientName} · fixo de {fmt(originalDate)} às {block.time}</p>
          </div>
          <button onClick={onClose} className="text-[#444] hover:text-white text-2xl leading-none w-8 h-8 flex items-center justify-center">×</button>
        </div>
        <form onSubmit={save} className="p-5 space-y-4">
          <p className="text-[#666] text-xs">Escolha o novo dia e horário dentro desta semana. O horário original fica livre para outros clientes; o cliente continua fixo nas próximas semanas.</p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[#444] text-xs block mb-1">Novo dia</label>
              <select value={newDate} onChange={(e) => setNewDate(e.target.value)} className="input-field">
                {weekDates.map((d) => (
                  <option key={d} value={d}>{DAYS[new Date(d + 'T12:00:00').getDay()]} · {fmt(d)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[#444] text-xs block mb-1">Novo horário</label>
              <input type="time" value={newTime} onChange={(e) => setNewTime(e.target.value)} className="input-field" required />
            </div>
          </div>
          {error && <p className="text-red-400 text-sm">{error}</p>}
          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose} className="flex-1 bg-[#111] border border-[#1E1E1E] text-[#555] py-2.5 rounded-xl text-sm hover:text-white transition-all">Cancelar</button>
            <button type="submit" disabled={saving} className="flex-1 btn-primary py-2.5 text-sm disabled:opacity-50">{saving ? 'Salvando...' : 'Confirmar'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function MiniStat({ label, value, color }) {
  const colors = { blue: 'text-blue-400', green: 'text-green-400' };
  return (
    <div className="bg-[#0d0d0d] border border-[#161616] rounded-xl px-3 py-2.5">
      <p className="text-[#444] text-[11px]">{label}</p>
      <p className={`text-lg font-bold ${colors[color] || 'text-white'}`}>{value}</p>
    </div>
  );
}

function FreeGap({ mins, from, to }) {
  return (
    <div className="flex items-center gap-3 px-1 py-0.5">
      <div className="flex-1 border-t border-dashed border-[#1c1c1c]" />
      <span className="text-[#3d3d3d] text-[11px] shrink-0">livre {durLabel(mins)} · {from}–{to}</span>
      <div className="flex-1 border-t border-dashed border-[#1c1c1c]" />
    </div>
  );
}

const PIX_KEY_TYPES = [
  { value: 'phone',  label: 'Telefone' },
  { value: 'cpf',    label: 'CPF' },
  { value: 'cnpj',   label: 'CNPJ' },
  { value: 'email',  label: 'E-mail' },
  { value: 'random', label: 'Chave aleatória' },
];

// Configuração do Pix. Desligado (ou sem chave), o agendamento online segue como sempre.
// Jeito fácil: colar o "Pix copia e cola" do QR fixo do banco — o servidor tira dele a chave,
// o nome e a cidade. Também dá para escolher o tipo e digitar a chave.
function PixSettings() {
  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState({ keyType: 'phone', key: '', receiverName: '', city: '', policy: '', enabled: false });
  const [pixCode, setPixCode] = useState('');
  const [manual, setManual] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState({ type: '', text: '' });

  const apply = (d) => {
    setCfg(d);
    setForm({ keyType: d.keyType || 'phone', key: d.key || '', receiverName: d.receiverName || '', city: d.city || '', policy: d.policy || '', enabled: !!d.enabled });
  };
  useEffect(() => { getPixSettings().then((r) => apply(r.data)).catch(() => setMsg({ type: 'err', text: 'Erro ao carregar o Pix' })); }, []);

  const save = async (overrides = {}) => {
    setSaving(true); setMsg({ type: '', text: '' });
    try {
      const body = { ...form, ...overrides };
      if (pixCode.trim()) { body.pixCode = pixCode.trim(); delete body.key; delete body.keyType; }
      const r = await updatePixSettings(body);
      apply(r.data); setPixCode('');
      setMsg({ type: 'ok', text: r.data.active ? 'Salvo. Pix obrigatório LIGADO no agendamento.' : 'Salvo. Pix desligado: agendamento segue sem pagamento.' });
    } catch (err) {
      setMsg({ type: 'err', text: err.response?.data?.error || 'Erro ao salvar' });
    } finally { setSaving(false); }
  };

  if (!cfg) return <section className="card p-5"><p className="text-[#444] text-sm">Carregando Pix…</p></section>;

  const hasKey = !!cfg.key;
  return (
    <section className="card p-5">
      <h3 className="text-white font-semibold mb-1">Pix no agendamento</h3>
      <p className="text-[#444] text-xs mb-5">Ligado, o cliente só termina o agendamento online pagando o valor total no Pix (QR Code ou copia e cola) e enviando o comprovante no seu WhatsApp. O horário fica guardado como "Aguardando pagamento" até você conferir. Clientes fixos não pagam pelo site.</p>

      <div className={`flex items-center gap-2 mb-5 px-3 py-2.5 rounded-xl border text-sm ${cfg.active ? 'bg-green-900/20 border-green-800/40 text-green-400' : 'bg-[#111] border-[#1E1E1E] text-[#666]'}`}>
        <span className={`w-2 h-2 rounded-full ${cfg.active ? 'bg-green-400' : 'bg-[#444]'}`} />
        {cfg.active ? `Ligado — recebendo em ${PIX_KEY_TYPES.find((t) => t.value === cfg.keyType)?.label || 'chave'} ${cfg.key}` : hasKey ? 'Desligado — chave cadastrada' : 'Desligado — cadastre sua chave Pix'}
      </div>

      <div className="space-y-4">
        <div>
          <label className="text-[#333] text-xs block mb-1">Cole aqui o Pix copia e cola do seu QR fixo (app do banco → Receber → Pix)</label>
          <textarea value={pixCode} onChange={(e) => setPixCode(e.target.value)} rows={2}
            placeholder="00020126...6304XXXX" className="input-field resize-none font-mono text-xs" />
          <button type="button" onClick={() => setManual((v) => !v)} className="text-[#555] hover:text-white text-xs mt-1.5 transition-colors">
            {manual ? 'Esconder' : 'Prefiro digitar a chave'}
          </button>
        </div>

        {manual && (
          <div className="grid grid-cols-1 sm:grid-cols-[160px_1fr] gap-3">
            <div>
              <label className="text-[#333] text-xs block mb-1">Tipo da chave</label>
              <select value={form.keyType} onChange={(e) => setForm((f) => ({ ...f, keyType: e.target.value }))} className="input-field">
                {PIX_KEY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[#333] text-xs block mb-1">Chave Pix</label>
              <input value={form.key} onChange={(e) => setForm((f) => ({ ...f, key: e.target.value }))} className="input-field" />
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-[#333] text-xs block mb-1">Nome de quem recebe</label>
            <input value={form.receiverName} onChange={(e) => setForm((f) => ({ ...f, receiverName: e.target.value }))} placeholder="Ryann França" className="input-field" />
          </div>
          <div>
            <label className="text-[#333] text-xs block mb-1">Cidade</label>
            <input value={form.city} onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))} placeholder="Rio de Janeiro" className="input-field" />
          </div>
        </div>

        <div>
          <label className="text-[#333] text-xs block mb-1">Política de cancelamento (aparece antes do cliente pagar)</label>
          <textarea value={form.policy} onChange={(e) => setForm((f) => ({ ...f, policy: e.target.value }))} rows={3} maxLength={500} className="input-field resize-none" />
        </div>

        {msg.text && (
          <p className={`text-xs ${msg.type === 'err' ? 'text-red-400' : 'text-green-400'}`}>{msg.text}</p>
        )}

        <div className="flex flex-wrap gap-3">
          <button onClick={() => save()} disabled={saving} className="px-5 py-2.5 bg-[#111] border border-[#1E1E1E] text-[#aaa] text-sm rounded-xl hover:text-white transition-all disabled:opacity-50">
            {saving ? 'Salvando...' : 'Salvar dados'}
          </button>
          {cfg.enabled ? (
            <button onClick={() => save({ enabled: false })} disabled={saving} className="px-5 py-2.5 bg-red-900/20 border border-red-900/40 text-red-400 text-sm rounded-xl disabled:opacity-50">
              Desligar Pix
            </button>
          ) : (
            <button onClick={() => save({ enabled: true })} disabled={saving} className="btn-primary px-5 py-2.5 text-sm disabled:opacity-50">
              Ligar Pix obrigatório
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

// Selo do Pix: só informa. Conferir o pagamento é pelo comprovante no WhatsApp / extrato.
function PaymentBadge({ a }) {
  if (a.paymentStatus === 'pending' && a.status === 'confirmed') {
    return <span className="text-[11px] px-2 py-0.5 rounded-full border border-yellow-800/50 bg-yellow-900/20 text-yellow-400">Aguardando pagamento</span>;
  }
  if (a.paymentStatus === 'informed' && a.status === 'cancelled') {
    return <span className="text-[11px] px-2 py-0.5 rounded-full border border-red-800/50 bg-red-900/20 text-red-400">Reembolso pendente</span>;
  }
  if (a.paymentStatus === 'informed') {
    return <span className="text-[11px] px-2 py-0.5 rounded-full border border-green-800/50 bg-green-900/20 text-green-400">Pix informado</span>;
  }
  return null;
}

function ApptRow({ a, onEdit, onStatusChange, onDelete }) {
  const end = addMin(a.time, a.totalDuration || 0);
  const st = STATUS_CONFIG[a.status];
  const waMsg = `Olá ${a.clientName}! 👋 Sobre seu agendamento: ${apptServiceNames(a)} — ${fmt(a.date)} às ${a.time}. Qualquer dúvida, é só me chamar por aqui. 😊`;
  const waHref = whatsappUrl(a.clientPhone, waMsg);
  return (
    <div className={`card border ${st?.bg} p-4`}>
      <div className="flex gap-4">
        {/* Coluna de horário */}
        <div className="flex flex-col items-center w-16 shrink-0">
          <span className="text-white text-lg font-bold leading-tight">{a.time}</span>
          <span className="text-[#555] text-[11px]">até {end}</span>
          <span className="mt-1 text-[10px] text-[#777] bg-[#111] border border-[#1E1E1E] rounded px-1.5 py-0.5">{durLabel(a.totalDuration || 0)}</span>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <p className="text-white font-semibold truncate">{a.clientName}</p>
            <div className="flex items-center gap-1.5 shrink-0">
              {a.recurringBlockId && (
                <span className="text-[11px] px-2 py-0.5 rounded-full border border-purple-800/50 bg-purple-900/20 text-purple-300">Fixo</span>
              )}
              <PaymentBadge a={a} />
              <span className={`text-[11px] px-2 py-0.5 rounded-full border ${st?.bg} ${st?.color}`}>{st?.label}</span>
            </div>
          </div>
          <p className="text-[#888] text-sm mt-0.5">{apptServiceNames(a)}</p>

          <div className="flex items-center gap-3 mt-1.5 flex-wrap">
            <span className="text-blue-400 text-sm font-semibold">{fmtCurrency(a.price)}</span>
            <a
              href={waHref}
              target="_blank"
              rel="noreferrer"
              className="text-[#666] hover:text-green-400 text-xs inline-flex items-center gap-1 transition-colors"
            >
              <WhatsAppIcon /> {formatPhone(a.clientPhone)}
            </a>
          </div>

          {a.notes && (
            <p className="text-[#777] text-xs mt-2 bg-[#0d0d0d] border border-[#161616] rounded-lg px-2.5 py-1.5">📝 {a.notes}</p>
          )}

          {/* Ações rápidas */}
          <div className="flex flex-wrap gap-2 mt-3">
            {a.status !== 'completed' && (
              <ActionBtn color="green" onClick={() => onStatusChange(a.id, 'completed')}>Concluído</ActionBtn>
            )}
            {a.status !== 'no_show' && (
              <ActionBtn color="yellow" onClick={() => onStatusChange(a.id, 'no_show')}>Faltou</ActionBtn>
            )}
            {a.status !== 'confirmed' && (
              <ActionBtn color="blue" onClick={() => onStatusChange(a.id, 'confirmed')}>Reabrir</ActionBtn>
            )}
            <ActionBtn color="blue" onClick={onEdit}>Editar</ActionBtn>
            <ActionBtn color="red" onClick={() => onStatusChange(a.id, 'cancelled')}>Cancelar</ActionBtn>
            <button
              onClick={() => onDelete(a.id)}
              className="ml-auto px-3 py-1.5 bg-[#1a1a1a] border border-[#252525] text-[#444] text-xs rounded-lg hover:text-red-400 transition-all"
            >
              Excluir
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function WhatsAppIcon() {
  return (
    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-current" aria-hidden="true">
      <path d="M.057 24l1.687-6.163a11.867 11.867 0 01-1.587-5.946C.16 5.335 5.495 0 12.05 0a11.817 11.817 0 018.413 3.488 11.824 11.824 0 013.48 8.414c-.003 6.557-5.338 11.892-11.893 11.892a11.9 11.9 0 01-5.688-1.448L.057 24zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884a9.86 9.86 0 001.51 5.26l-.999 3.648 3.738-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.5-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z"/>
    </svg>
  );
}

/* ─────────────────── CLIENTES ─────────────────── */
function TabClientes() {
  const [clients, setClients] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);

  const load = (q) => {
    setLoading(true);
    getClients(q).then((r) => setClients(r.data)).finally(() => setLoading(false));
  };
  useEffect(() => { load(''); }, []);

  const handleSearch = (e) => { e.preventDefault(); load(search); };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-white">Clientes</h2>
        <span className="text-[#444] text-sm">{clients.length} encontrados</span>
      </div>
      <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome ou telefone..." className="input-field flex-1 min-w-[200px]" />
        <button type="submit" className="btn-primary px-4 py-2 text-sm">Buscar</button>
        <button type="button" onClick={() => { setSearch(''); load(''); }} className="px-4 py-2 bg-[#111] border border-[#1E1E1E] text-[#555] text-sm rounded-xl hover:text-white transition-all">
          Limpar
        </button>
      </form>

      {loading ? <Spinner /> : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {clients.map((c) => (
            <div
              key={c.id}
              className={`card p-4 cursor-pointer transition-all hover:border-blue-900/50 ${selected === c.id ? 'border-blue-800/60' : ''}`}
              onClick={() => setSelected(selected === c.id ? null : c.id)}
            >
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-white font-medium">{c.clientName}</p>
                  <p className="text-[#444] text-sm">{formatPhone(c.clientPhone)}</p>
                </div>
                <div className="text-right">
                  <p className="text-blue-400 font-bold text-sm">{fmtCurrency(c.totalSpent)}</p>
                  <p className="text-[#444] text-xs">{c.totalVisits} visita{c.totalVisits !== 1 ? 's' : ''}</p>
                </div>
              </div>
              {c.lastVisit && <p className="text-[#333] text-xs mt-2">Última: {fmt(c.lastVisit)}</p>}

              {selected === c.id && (
                <div className="mt-4 border-t border-[#1a1a1a] pt-4 space-y-2">
                  <p className="text-[#444] text-xs mb-3">Histórico</p>
                  {c.appointments.slice(0, 8).map((a) => (
                    <div key={a.id} className={`flex items-center justify-between px-3 py-2 rounded-lg border text-sm ${STATUS_CONFIG[a.status]?.bg}`}>
                      <span className="text-[#aaa] text-xs">{fmt(a.date)} {a.time} · {apptServiceNames(a)}</span>
                      <span className={`text-xs ${STATUS_CONFIG[a.status]?.color}`}>{STATUS_CONFIG[a.status]?.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
          {clients.length === 0 && <p className="text-[#444] text-sm col-span-2">Nenhum cliente encontrado.</p>}
        </div>
      )}
    </div>
  );
}

/* ─────────────────── SERVIÇOS ─────────────────── */
function TabServicos() {
  const [services, setServices] = useState([]);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ name: '', price: '', duration: '', description: '', image: '' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  const load = () => {
    setLoading(true);
    getAllServices().then((r) => setServices(r.data)).finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite reenviar o mesmo arquivo
    if (!file) return;
    setUploading(true);
    setUploadError('');
    try {
      const r = await uploadServiceImage(file);
      setForm((f) => ({ ...f, image: r.data.url }));
    } catch (err) {
      setUploadError(err.response?.data?.error || 'Erro ao enviar a imagem');
    } finally { setUploading(false); }
  };

  const openNew = () => { setForm({ name: '', price: '', duration: '', description: '', image: '' }); setEditing('new'); };
  const openEdit = (s) => { setForm({ name: s.name, price: s.price, duration: s.duration, description: s.description, image: s.image || '' }); setEditing(s); };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing === 'new') await createService(form);
      else await updateService(editing.id, form);
      setEditing(null);
      load();
    } finally { setSaving(false); }
  };

  const handleToggle = async (s) => { await updateService(s.id, { active: !s.active }); load(); };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-white">Serviços</h2>
        <button onClick={openNew} className="btn-primary px-4 py-2 text-sm">+ Novo serviço</button>
      </div>

      {editing && (
        <div className="card p-5">
          <h3 className="text-white font-medium mb-4">{editing === 'new' ? 'Novo serviço' : `Editar: ${editing.name}`}</h3>
          <form onSubmit={handleSave} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="text-[#444] text-xs block mb-1">Nome</label>
              <input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Ex: Corte + Barba" className="input-field" required />
            </div>
            <div>
              <label className="text-[#444] text-xs block mb-1">Preço (R$)</label>
              <input type="number" step="0.01" value={form.price} onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))} placeholder="0.00" className="input-field" required />
            </div>
            <div>
              <label className="text-[#444] text-xs block mb-1">Duração (minutos)</label>
              <input type="number" value={form.duration} onChange={(e) => setForm((f) => ({ ...f, duration: e.target.value }))} placeholder="30" className="input-field" required />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[#444] text-xs block mb-1">Descrição</label>
              <input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="Descrição breve do serviço" className="input-field" required />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[#444] text-xs block mb-1">Foto do serviço (opcional)</label>
              <div className="flex gap-3 items-start">
                <div className="flex-1 space-y-2">
                  <label className={`flex items-center justify-center gap-2 w-full py-3 rounded-xl border border-dashed cursor-pointer transition-all text-sm ${uploading ? 'border-blue-700/50 text-blue-400' : 'border-[#2a2a2a] text-[#888] hover:border-blue-700/50 hover:text-white'}`}>
                    <input type="file" accept="image/*" className="hidden" onChange={handleUpload} disabled={uploading} />
                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path strokeLinecap="round" strokeLinejoin="round" d="M12 16V4m0 0L8 8m4-4l4 4M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2" /></svg>
                    {uploading ? 'Enviando...' : 'Enviar foto do celular'}
                  </label>
                  <input value={form.image} onChange={(e) => setForm((f) => ({ ...f, image: e.target.value }))} placeholder="ou cole o link de uma imagem" className="input-field" />
                </div>
                {mediaUrl(form.image) && (
                  <img src={mediaUrl(form.image)} alt="" className="w-20 h-20 rounded-lg object-cover border border-[#1E1E1E] shrink-0" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                )}
              </div>
              {uploadError && <p className="text-red-400 text-[11px] mt-1">{uploadError}</p>}
              <p className="text-[#333] text-[11px] mt-1">Envie uma foto direto do celular/galeria (JPG, PNG ou WEBP, até 5 MB) ou cole um link. Aparece no carrossel do site.</p>
            </div>
            <div className="sm:col-span-2 flex gap-3">
              <button type="submit" disabled={saving} className="btn-primary px-5 py-2 text-sm disabled:opacity-50">
                {saving ? 'Salvando...' : 'Salvar'}
              </button>
              <button type="button" onClick={() => setEditing(null)} className="px-5 py-2 bg-[#111] border border-[#1E1E1E] text-[#555] text-sm rounded-xl hover:text-white transition-all">
                Cancelar
              </button>
            </div>
          </form>
        </div>
      )}

      {loading ? <Spinner /> : (
        <div className="space-y-3">
          {services.map((s) => (
            <div key={s.id} className={`card p-4 flex items-center justify-between transition-all ${!s.active ? 'opacity-40' : ''}`}>
              <div className="flex items-center gap-4 min-w-0">
                {mediaUrl(s.image)
                  ? <img src={mediaUrl(s.image)} alt="" className="w-14 h-14 rounded-lg object-cover border border-[#1E1E1E] shrink-0" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                  : <div className="w-14 h-14 rounded-lg bg-[#161616] border border-[#1E1E1E] flex items-center justify-center shrink-0 text-[#333] text-xs">sem foto</div>
                }
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-white font-medium truncate">{s.name}</p>
                    {!s.active && <span className="text-[#444] text-[10px] border border-[#222] px-1.5 py-0.5 rounded shrink-0">inativo</span>}
                  </div>
                  <p className="text-[#444] text-sm truncate">{s.description}</p>
                  <div className="flex gap-4 mt-1">
                    <span className="text-blue-500 text-sm font-medium">{fmtCurrency(s.price)}</span>
                    <span className="text-[#444] text-sm">{s.duration} min</span>
                  </div>
                </div>
              </div>
              <div className="flex gap-2 ml-4 shrink-0">
                <button onClick={() => openEdit(s)} className="px-3 py-1.5 bg-[#111] border border-[#1E1E1E] text-[#555] text-xs rounded-lg hover:text-white transition-all">Editar</button>
                <button onClick={() => handleToggle(s)} className={`px-3 py-1.5 text-xs rounded-lg border transition-all ${s.active ? 'bg-[#111] border-[#1E1E1E] text-[#555] hover:text-yellow-400' : 'bg-green-900/30 border-green-800/50 text-green-400'}`}>
                  {s.active ? 'Desativar' : 'Ativar'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ─────────────────── CONFIG ─────────────────── */
function TabConfig() {
  const [hours, setHours] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [recurring, setRecurring] = useState([]);
  const [services, setServices] = useState([]);
  const [editingFixo, setEditingFixo] = useState(null);
  const [saving, setSaving] = useState(false);
  const [newBlock, setNewBlock] = useState({ date: '', reason: '', startTime: '', endTime: '' });
  const [newRecurring, setNewRecurring] = useState({ clientName: '', clientPhone: '', dayOfWeek: '1', time: '', notes: '', serviceIds: [] });
  const [whatsapp, setWhatsapp] = useState('');
  const [agendaOpen, setAgendaOpen] = useState(true);
  const [agendaUntil, setAgendaUntil] = useState('');
  const [agendaSaturday, setAgendaSaturday] = useState(saturdayOnOrAfter(todayBR()));
  const [savingWindow, setSavingWindow] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    Promise.all([getBusinessHours(), getDayBlocks(), getRecurringBlocks(), getBookingSettings(), getAllServices()])
      .then(([h, b, r, s, sv]) => {
        setHours(h.data); setBlocks(b.data); setRecurring(r.data);
        setServices((sv.data || []).filter((x) => x.active));
        if (s.data?.whatsapp !== undefined) setWhatsapp(s.data.whatsapp || '');
        if (s.data?.agendaOpen !== undefined) setAgendaOpen(s.data.agendaOpen);
        setAgendaUntil(s.data?.agendaOpenUntil || '');
        if (s.data?.agendaSaturday) setAgendaSaturday(s.data.agendaSaturday);
      })
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  const saveWindow = async () => {
    setSavingWindow(true);
    try {
      await updateBookingSettings({ whatsapp, agendaOpen, agendaOpenUntil: agendaUntil || null });
      load();
    }
    finally { setSavingWindow(false); }
  };

  const updateHour = (idx, field, value) => setHours((prev) => prev.map((h, i) => i === idx ? { ...h, [field]: value } : h));

  const saveHours = async () => {
    setSaving(true);
    await updateBusinessHours(hours);
    setSaving(false);
  };

  const handleAddBlock = async (e) => {
    e.preventDefault();
    await createDayBlock({ date: newBlock.date, reason: newBlock.reason, startTime: newBlock.startTime || null, endTime: newBlock.endTime || null });
    setNewBlock({ date: '', reason: '', startTime: '', endTime: '' });
    load();
  };

  const handleAddRecurring = async (e) => {
    e.preventDefault();
    await createRecurringBlock(newRecurring);
    setNewRecurring({ clientName: '', clientPhone: '', dayOfWeek: '1', time: '', notes: '', serviceIds: [] });
    load();
  };
  const toggleNewService = (id) =>
    setNewRecurring((r) => ({
      ...r,
      serviceIds: r.serviceIds.includes(id) ? r.serviceIds.filter((x) => x !== id) : [...r.serviceIds, id],
    }));

  if (loading) return <Spinner />;

  return (
    <div className="space-y-10">
      <h2 className="text-xl font-bold text-white">Configurações</h2>

      {/* Agenda (abrir/fechar) e contato */}
      {(() => {
        const today = todayBR();
        const sat = agendaSaturday || saturdayOnOrAfter(today);
        const ceiling = agendaUntil && agendaUntil < sat ? agendaUntil : sat;
        const effOpen = agendaOpen && today <= ceiling;
        return (
          <section className="card p-5">
            <h3 className="text-white font-semibold mb-1">Agenda</h3>
            <p className="text-[#444] text-xs mb-5">Abra a agenda da semana e escolha até quando os clientes podem marcar. Limite máximo: o sábado da semana ({fmt(sat)}). Ela fecha sozinha quando a data passa.</p>

            {/* Estado atual */}
            <div className={`flex items-center gap-2 mb-5 px-3 py-2.5 rounded-xl border text-sm ${effOpen ? 'bg-green-900/20 border-green-800/40 text-green-400' : 'bg-red-900/20 border-red-800/40 text-red-400'}`}>
              <span className={`w-2 h-2 rounded-full ${effOpen ? 'bg-green-400' : 'bg-red-400'}`} />
              {effOpen ? `Aberta — clientes podem marcar até ${fmt(ceiling)}` : 'Fechada — clientes não conseguem marcar'}
            </div>

            <div className="flex flex-wrap items-end gap-4">
              {/* Liga/desliga */}
              <div>
                <label className="text-[#333] text-xs block mb-1">Agenda</label>
                <label className="flex items-center gap-2 cursor-pointer h-[42px]" onClick={() => setAgendaOpen((v) => !v)}>
                  <div className={`w-9 h-5 rounded-full relative transition-all ${agendaOpen ? 'bg-blue-600' : 'bg-[#222]'}`}>
                    <div className="w-3.5 h-3.5 rounded-full bg-white absolute top-0.5 transition-all" style={{ left: agendaOpen ? '18px' : '2px' }} />
                  </div>
                  <span className="text-[#555] text-xs w-14">{agendaOpen ? 'Aberta' : 'Fechada'}</span>
                </label>
              </div>
              {/* Data limite */}
              <div>
                <label className="text-[#333] text-xs block mb-1">Aberta até</label>
                <input
                  type="date"
                  value={agendaUntil}
                  min={today}
                  max={sat}
                  onChange={(e) => setAgendaUntil(e.target.value)}
                  className="input-field w-44"
                />
              </div>
              {/* Atalho */}
              <button
                type="button"
                onClick={() => { setAgendaOpen(true); setAgendaUntil(sat); }}
                className="px-4 py-2.5 bg-[#111] border border-[#1E1E1E] text-[#888] text-sm rounded-xl hover:text-white hover:border-[#333] transition-all"
              >
                Abrir até sábado
              </button>
              <button onClick={saveWindow} disabled={savingWindow} className="btn-primary px-5 py-2.5 text-sm disabled:opacity-50">
                {savingWindow ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
            <p className="text-[#333] text-[11px] mt-3">Deixe a data em branco para abrir até o sábado automaticamente. Clientes fixos não são afetados por abrir/fechar.</p>
          </section>
        );
      })()}

      {/* Pix obrigatório no agendamento online */}
      <PixSettings />

      {/* Contato */}
      <section className="card p-5">
        <h3 className="text-white font-semibold mb-1">WhatsApp da barbearia</h3>
        <p className="text-[#444] text-xs mb-5">Número que recebe a confirmação que o cliente envia ao finalizar o agendamento.</p>
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="text-[#333] text-xs block mb-1">Número</label>
            <input
              type="tel"
              value={whatsapp}
              onChange={(e) => setWhatsapp(e.target.value)}
              placeholder="(21) 99999-9999"
              className="input-field w-48"
            />
          </div>
          <button onClick={saveWindow} disabled={savingWindow} className="btn-primary px-5 py-2.5 text-sm disabled:opacity-50">
            {savingWindow ? 'Salvando...' : 'Salvar'}
          </button>
        </div>
      </section>

      {/* Horários */}
      <section className="card p-5">
        <h3 className="text-white font-semibold mb-5">Horário de funcionamento</h3>
        <div className="space-y-4">
          {hours.map((h, idx) => (
            <div key={h.dayOfWeek} className="flex flex-wrap items-center gap-3">
              <span className="text-[#888] text-sm w-16">{DAYS_FULL[h.dayOfWeek]}</span>
              <label className="flex items-center gap-2 cursor-pointer" onClick={() => updateHour(idx, 'isOpen', !h.isOpen)}>
                <div className={`w-9 h-5 rounded-full relative transition-all ${h.isOpen ? 'bg-blue-600' : 'bg-[#222]'}`}>
                  <div className={`w-3.5 h-3.5 rounded-full bg-white absolute top-0.5 transition-all ${h.isOpen ? 'left-4.5' : 'left-0.5'}`} style={{ left: h.isOpen ? '18px' : '2px' }} />
                </div>
                <span className="text-[#555] text-xs w-14">{h.isOpen ? 'Aberto' : 'Fechado'}</span>
              </label>
              {h.isOpen && (
                <>
                  <div>
                    <label className="text-[#333] text-xs block">Abre</label>
                    <input type="time" value={h.openTime} onChange={(e) => updateHour(idx, 'openTime', e.target.value)} className="input-field py-1.5 w-28" />
                  </div>
                  <div>
                    <label className="text-[#333] text-xs block">Fecha</label>
                    <input type="time" value={h.closeTime} onChange={(e) => updateHour(idx, 'closeTime', e.target.value)} className="input-field py-1.5 w-28" />
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
        <button onClick={saveHours} disabled={saving} className="btn-primary mt-6 px-5 py-2 text-sm disabled:opacity-50">
          {saving ? 'Salvando...' : 'Salvar horários'}
        </button>
      </section>

      {/* Bloqueios de dia */}
      <section className="card p-5">
        <h3 className="text-white font-semibold mb-1">Bloqueios de agenda</h3>
        <p className="text-[#444] text-xs mb-5">Bloquear dias específicos (férias, feriados). Sem horário = dia inteiro bloqueado.</p>
        <form onSubmit={handleAddBlock} className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
          <div>
            <label className="text-[#444] text-xs block mb-1">Data</label>
            <input type="date" value={newBlock.date} onChange={(e) => setNewBlock((b) => ({ ...b, date: e.target.value }))} className="input-field" required />
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Motivo</label>
            <input value={newBlock.reason} onChange={(e) => setNewBlock((b) => ({ ...b, reason: e.target.value }))} placeholder="ex: Férias" className="input-field" />
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Início (opcional)</label>
            <input type="time" value={newBlock.startTime} onChange={(e) => setNewBlock((b) => ({ ...b, startTime: e.target.value }))} className="input-field" />
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Fim (opcional)</label>
            <input type="time" value={newBlock.endTime} onChange={(e) => setNewBlock((b) => ({ ...b, endTime: e.target.value }))} className="input-field" />
          </div>
          <button type="submit" className="btn-primary px-4 py-2 text-sm sm:col-span-4">Adicionar bloqueio</button>
        </form>
        <div className="space-y-2">
          {blocks.length === 0 && <p className="text-[#333] text-sm">Nenhum bloqueio cadastrado.</p>}
          {blocks.map((b) => (
            <div key={b.id} className="flex items-center justify-between px-4 py-3 bg-[#111] border border-[#1E1E1E] rounded-xl">
              <div>
                <p className="text-white text-sm">{fmt(b.date)} · {b.startTime ? `${b.startTime}–${b.endTime}` : 'Dia inteiro'}</p>
                {b.reason && <p className="text-[#444] text-xs">{b.reason}</p>}
              </div>
              <button onClick={() => { deleteDayBlock(b.id).then(load); }} className="text-[#333] hover:text-red-400 text-xs ml-4 transition-colors">Remover</button>
            </div>
          ))}
        </div>
      </section>

      {/* Clientes fixos */}
      <section className="card p-5">
        <h3 className="text-white font-semibold mb-1">Clientes fixos (horários recorrentes)</h3>
        <p className="text-[#444] text-xs mb-5">Reserva permanente por dia da semana. Defina o serviço habitual para registrar o valor ao concluir.</p>
        <form onSubmit={handleAddRecurring} className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
          <div>
            <label className="text-[#444] text-xs block mb-1">Nome</label>
            <input value={newRecurring.clientName} onChange={(e) => setNewRecurring((r) => ({ ...r, clientName: e.target.value }))} placeholder="Nome do cliente" className="input-field" required />
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Telefone (opcional)</label>
            <input value={newRecurring.clientPhone} onChange={(e) => setNewRecurring((r) => ({ ...r, clientPhone: maskPhone(e.target.value) }))} placeholder="(21) 99999-9999" className="input-field" />
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Dia da semana</label>
            <select value={newRecurring.dayOfWeek} onChange={(e) => setNewRecurring((r) => ({ ...r, dayOfWeek: e.target.value }))} className="input-field">
              {DAYS_FULL.map((d, i) => <option key={i} value={i}>{d}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Horário</label>
            <input type="time" value={newRecurring.time} onChange={(e) => setNewRecurring((r) => ({ ...r, time: e.target.value }))} className="input-field" required />
          </div>
          <div className="sm:col-span-4">
            <label className="text-[#444] text-xs block mb-1">Obs (opcional)</label>
            <input value={newRecurring.notes} onChange={(e) => setNewRecurring((r) => ({ ...r, notes: e.target.value }))} className="input-field" />
          </div>
          <div className="sm:col-span-4">
            <label className="text-[#444] text-xs block mb-2">Serviço habitual</label>
            <ServicePicker services={services} selected={newRecurring.serviceIds} onToggle={toggleNewService} />
          </div>
          <button type="submit" className="btn-primary px-4 py-2 text-sm sm:col-span-4">Adicionar</button>
        </form>
        <div className="space-y-2">
          {recurring.length === 0 && <p className="text-[#333] text-sm">Nenhum cliente fixo cadastrado.</p>}
          {recurring.map((r) => (
            <div key={r.id} className="flex items-center justify-between px-4 py-3 bg-[#111] border border-[#1E1E1E] rounded-xl">
              <div>
                <p className="text-white text-sm">{r.clientName} · {DAYS_FULL[r.dayOfWeek]} às {r.time}</p>
                {fixoServiceNames(r)
                  ? <p className="text-[#666] text-xs">{fixoServiceNames(r)} · <span className="text-blue-400">{fmtCurrency(fixoValue(r))}</span></p>
                  : <p className="text-yellow-500/80 text-xs">Sem serviço definido</p>}
                {r.notes && <p className="text-[#444] text-xs">{r.notes}</p>}
              </div>
              <div className="flex gap-2 ml-4 shrink-0">
                <button onClick={() => setEditingFixo(r)} className="px-3 py-1.5 bg-[#111] border border-[#1E1E1E] text-[#555] text-xs rounded-lg hover:text-white transition-all">Editar</button>
                <button onClick={() => { deleteRecurringBlock(r.id).then(load); }} className="text-[#333] hover:text-red-400 text-xs transition-colors">Remover</button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {editingFixo && (
        <EditFixoModal
          block={editingFixo}
          services={services}
          onClose={() => setEditingFixo(null)}
          onSaved={() => { setEditingFixo(null); load(); }}
        />
      )}
    </div>
  );
}

// Seletor de serviços em "chips" (multi-seleção) reutilizável
function ServicePicker({ services, selected, onToggle }) {
  if (!services.length) return <p className="text-[#444] text-xs">Nenhum serviço ativo cadastrado.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {services.map((s) => {
        const on = selected.includes(s.id);
        return (
          <button
            type="button"
            key={s.id}
            onClick={() => onToggle(s.id)}
            className={`px-3 py-1.5 text-xs rounded-lg border transition-all ${on ? 'bg-blue-900/40 border-blue-700/60 text-blue-300' : 'bg-[#111] border-[#1E1E1E] text-[#666] hover:text-white'}`}
          >
            {s.name} · {fmtCurrency(s.price)}
          </button>
        );
      })}
    </div>
  );
}

// Modal para editar um cliente fixo (serviços, telefone, dia, horário)
function EditFixoModal({ block, services, onClose, onSaved }) {
  const [form, setForm] = useState({
    clientName: block.clientName,
    clientPhone: block.clientPhone ? maskPhone(block.clientPhone) : '',
    dayOfWeek: String(block.dayOfWeek),
    time: block.time,
    notes: block.notes || '',
    serviceIds: (block.services || []).map((s) => s.serviceId),
  });
  const [saving, setSaving] = useState(false);
  const toggle = (id) =>
    setForm((f) => ({ ...f, serviceIds: f.serviceIds.includes(id) ? f.serviceIds.filter((x) => x !== id) : [...f.serviceIds, id] }));

  const save = async () => {
    if (!form.clientName || !form.time) return;
    setSaving(true);
    try {
      await updateRecurringBlock(block.id, form);
      onSaved();
    } catch (e) {
      alert(e.response?.data?.error || 'Erro ao salvar.');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-white font-semibold mb-4">Editar cliente fixo</h3>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <label className="text-[#444] text-xs block mb-1">Nome</label>
            <input value={form.clientName} onChange={(e) => setForm((f) => ({ ...f, clientName: e.target.value }))} className="input-field" required />
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Telefone (opcional)</label>
            <input value={form.clientPhone} onChange={(e) => setForm((f) => ({ ...f, clientPhone: maskPhone(e.target.value) }))} placeholder="(21) 99999-9999" className="input-field" />
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Dia da semana</label>
            <select value={form.dayOfWeek} onChange={(e) => setForm((f) => ({ ...f, dayOfWeek: e.target.value }))} className="input-field">
              {DAYS_FULL.map((d, i) => <option key={i} value={i}>{d}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[#444] text-xs block mb-1">Horário</label>
            <input type="time" value={form.time} onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))} className="input-field" required />
          </div>
          <div className="col-span-2">
            <label className="text-[#444] text-xs block mb-1">Obs (opcional)</label>
            <input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} className="input-field" />
          </div>
          <div className="col-span-2">
            <label className="text-[#444] text-xs block mb-2">Serviço habitual</label>
            <ServicePicker services={services} selected={form.serviceIds} onToggle={toggle} />
          </div>
        </div>
        <div className="flex gap-3 mt-6">
          <button onClick={onClose} className="flex-1 py-2.5 text-sm border border-[#1E1E1E] text-[#666] rounded-xl hover:text-white transition-all">Cancelar</button>
          <button onClick={save} disabled={saving} className="flex-1 btn-primary py-2.5 text-sm disabled:opacity-50">{saving ? 'Salvando...' : 'Salvar'}</button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────── SHARED ─────────────────── */
function KpiCard({ title, value, sub, color, delta }) {
  const colors = { blue: 'text-blue-400', green: 'text-green-400', gray: 'text-white' };
  return (
    <div className="card p-5">
      <p className="text-[#444] text-xs mb-3">{title}</p>
      <p className={`text-xl sm:text-2xl font-bold whitespace-nowrap ${colors[color] || 'text-white'}`}>{value}</p>
      {(sub || delta != null) && (
        <p className="text-[#333] text-xs mt-1">
          {delta != null && (
            <span className={`font-semibold mr-1 ${delta >= 0 ? 'text-green-500' : 'text-red-400'}`}>
              {delta >= 0 ? '▲' : '▼'} {Math.abs(delta)}%
            </span>
          )}
          {sub}
        </p>
      )}
    </div>
  );
}

function ActionBtn({ color, onClick, children }) {
  const styles = {
    blue:   'bg-blue-900/30 border-blue-800/40 text-blue-400 hover:bg-blue-900/50',
    green:  'bg-green-900/40 border-green-800/50 text-green-400 hover:bg-green-900/60',
    yellow: 'bg-yellow-900/30 border-yellow-800/40 text-yellow-400 hover:bg-yellow-900/50',
    red:    'bg-red-900/20 border-red-900/40 text-red-400 hover:bg-red-900/40',
  };
  return (
    <button onClick={onClick} className={`px-3 py-1.5 border text-xs rounded-lg transition-all ${styles[color]}`}>
      {children}
    </button>
  );
}

function EditModal({ appointment, onClose, onSaved }) {
  const [allServices, setAllServices] = useState([]);
  const [form, setForm] = useState({
    clientName:  appointment.clientName,
    clientPhone: formatPhone(appointment.clientPhone),
    date:        appointment.date,
    time:        appointment.time,
    notes:       appointment.notes || '',
    serviceIds:  appointment.services?.map((as) => as.serviceId) || [],
  });
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState('');

  useEffect(() => {
    getAllServices().then((r) => setAllServices(r.data.filter((s) => s.active)));
  }, []);

  const toggleSvc = (id) =>
    setForm((f) => ({
      ...f,
      serviceIds: f.serviceIds.includes(id) ? f.serviceIds.filter((s) => s !== id) : [...f.serviceIds, id],
    }));

  const handleSave = async (e) => {
    e.preventDefault();
    if (form.serviceIds.length === 0) { setError('Selecione ao menos um serviço'); return; }
    setSaving(true); setError('');
    try {
      await updateAppointment(appointment.id, form);
      onSaved();
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao salvar alterações');
    } finally { setSaving(false); }
  };

  const totalDur   = allServices.filter((s) => form.serviceIds.includes(s.id)).reduce((t, s) => t + s.duration, 0);
  const totalPrice = allServices.filter((s) => form.serviceIds.includes(s.id)).reduce((t, s) => t + s.price, 0);

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-end sm:items-center justify-center px-4">
      <div className="bg-[#0d0d0d] border border-[#1E1E1E] rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto">
        <div className="px-5 py-4 border-b border-[#1a1a1a] flex items-center justify-between sticky top-0 bg-[#0d0d0d] z-10">
          <div>
            <h3 className="text-white font-semibold text-sm">Editar agendamento</h3>
            <p className="text-[#444] text-xs">#{appointment.id} · {appointment.clientName}</p>
          </div>
          <button onClick={onClose} className="text-[#444] hover:text-white text-2xl leading-none w-8 h-8 flex items-center justify-center">×</button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-5">
          {/* Cliente */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[#444] text-xs block mb-1">Nome</label>
              <input value={form.clientName} onChange={(e) => setForm((f) => ({ ...f, clientName: e.target.value }))}
                className="input-field" required />
            </div>
            <div>
              <label className="text-[#444] text-xs block mb-1">Telefone</label>
              <input type="tel" inputMode="numeric" value={form.clientPhone} onChange={(e) => setForm((f) => ({ ...f, clientPhone: maskPhone(e.target.value) }))}
                className="input-field" required />
            </div>
          </div>

          {/* Data e hora */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[#444] text-xs block mb-1">Data</label>
              <input type="date" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
                className="input-field" required />
            </div>
            <div>
              <label className="text-[#444] text-xs block mb-1">Horário</label>
              <input type="time" value={form.time} onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))}
                className="input-field" required />
            </div>
          </div>

          {/* Serviços */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-[#444] text-xs">Serviços</label>
              {form.serviceIds.length > 0 && (
                <span className="text-[#444] text-xs">{totalDur} min · {fmtCurrency(totalPrice)}</span>
              )}
            </div>
            <div className="space-y-2">
              {allServices.map((s) => {
                const checked = form.serviceIds.includes(s.id);
                return (
                  <label key={s.id}
                    className={`flex items-center justify-between px-3 py-2.5 rounded-xl border cursor-pointer transition-all ${
                      checked ? 'bg-blue-950/40 border-blue-800/50' : 'bg-[#111] border-[#1E1E1E] hover:border-[#2a2a2a]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-all ${checked ? 'border-blue-500 bg-blue-600' : 'border-[#333]'}`}>
                        {checked && <div className="w-2 h-1.5 bg-white rounded-sm" />}
                      </div>
                      <div>
                        <p className={`text-sm ${checked ? 'text-blue-300' : 'text-white'}`}>{s.name}</p>
                        <p className="text-[#444] text-xs">{s.duration} min</p>
                      </div>
                    </div>
                    <span className="text-[#555] text-sm shrink-0 ml-3">{fmtCurrency(s.price)}</span>
                    <input type="checkbox" className="hidden" checked={checked} readOnly onClick={() => toggleSvc(s.id)} />
                  </label>
                );
              })}
            </div>
          </div>

          {/* Observações */}
          <div>
            <label className="text-[#444] text-xs block mb-1">Observações</label>
            <textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              rows={2} className="input-field resize-none" placeholder="Opcional..." />
          </div>

          {error && (
            <div className="bg-red-900/20 border border-red-900/40 rounded-xl px-3 py-2">
              <p className="text-red-400 text-sm">{error}</p>
            </div>
          )}

          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose}
              className="flex-1 bg-[#111] border border-[#1E1E1E] text-[#555] py-2.5 rounded-xl text-sm hover:text-white transition-all">
              Cancelar
            </button>
            <button type="submit" disabled={saving}
              className="flex-1 btn-primary py-2.5 text-sm disabled:opacity-50">
              {saving ? 'Salvando...' : 'Salvar alterações'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function Spinner() {
  return (
    <div className="flex justify-center py-16">
      <div className="w-6 h-6 border-2 border-[#222] border-t-blue-500 rounded-full animate-spin" />
    </div>
  );
}
