import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { informPayment } from '../services/api';
import { whatsappUrl } from '../utils/whatsapp';

function fmtCurrency(v) {
  return `R$ ${Number(v || 0).toFixed(2).replace('.', ',')}`;
}

// Mensagem que o cliente manda ao Ryann junto com o comprovante.
// Emojis por código Unicode (\u{...}) pelo mesmo motivo do Booking: não quebram no WhatsApp.
export function receiptMsg(appt, pix) {
  const services = appt.services?.map((as) => as.service?.name).filter(Boolean).join(' + ') || '-';
  const dataFmt = new Date(appt.date + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  return (
    `Olá, Ryann!\u{1F44B}\n` +
    `Paguei o Pix do meu agendamento. Segue o comprovante \u{1F447}\n\n` +
    `\u{1F464} Nome: ${appt.clientName}\n` +
    `\u{2702}\u{FE0F} Serviço: ${services}\n` +
    `\u{1F4C5} Data: ${dataFmt}\n` +
    `\u{1F550} Horário: ${appt.time}\n` +
    `\u{1F4B0} Valor: ${fmtCurrency(pix?.amount ?? appt.paymentAmount ?? appt.price)}\n` +
    `\u{1F516} Código: ${pix?.txid || appt.pixTxid || ''}`
  );
}

// Copia texto com reserva para navegadores sem Clipboard API (ou fora de HTTPS)
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.fontSize = '16px'; // evita o zoom do iPhone ao focar
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length); // iPhone ignora o select() sozinho
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
}

// Tela de pagamento Pix: QR + copia e cola do agendamento, política antes de pagar e
// o "Já paguei" que marca como informado e abre o WhatsApp do Ryann para o comprovante.
export default function PixPayment({ appointment, pix, phone, whatsapp, onInformed }) {
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(pix.payload, { margin: 1, width: 560, errorCorrectionLevel: 'M' })
      .then((url) => { if (alive) setQr(url); })
      .catch(() => { if (alive) setQr(''); });
    return () => { alive = false; };
  }, [pix.payload]);

  const handleCopy = async () => {
    const ok = await copyText(pix.payload);
    setCopied(ok);
    if (ok) setTimeout(() => setCopied(false), 2500);
  };

  const handlePaid = async () => {
    setSending(true); setError('');
    try {
      const r = await informPayment(appointment.id, phone);
      onInformed?.(r.data);
      if (whatsapp) window.location.href = whatsappUrl(whatsapp, receiptMsg(appointment, pix));
    } catch (err) {
      setError(err.response?.data?.error || 'Não foi possível registrar. Tente de novo.');
    } finally { setSending(false); }
  };

  return (
    <div className="space-y-5">
      {/* Valor + como pagar */}
      <div className="card p-5 text-center">
        <p className="text-white font-semibold">Pague o Pix para confirmar seu horário</p>
        <p className="text-[#555] text-xs mt-3">Valor</p>
        <p className="text-blue-400 text-4xl font-bold">{fmtCurrency(pix.amount)}</p>
        <p className="text-[#666] text-xs mt-1">Para {pix.receiverName} · código {pix.txid}</p>
      </div>

      {/* No celular o caminho principal é copiar e colar no app do banco (não dá para escanear
          a própria tela); no computador o QR vem primeiro. A ordem muda só pelo CSS. */}
      <div className="flex flex-col gap-5">
        <div className="card p-4 order-1 sm:order-2">
          <button type="button" onClick={handleCopy}
            className={`w-full py-4 rounded-xl text-base font-bold transition-all ${copied ? 'bg-green-600 text-white' : 'btn-primary'}`}>
            {copied ? 'Código copiado ✓' : 'Copiar código Pix'}
          </button>
          {copied && <p className="text-green-400 text-xs text-center mt-2">Agora abra o app do seu banco e cole no Pix copia e cola.</p>}

          <ol className="mt-4 space-y-1.5 text-sm text-[#bbb]">
            <li><span className="text-blue-400 font-bold mr-1.5">1.</span>Toque em <b className="text-white">Copiar código Pix</b></li>
            <li><span className="text-blue-400 font-bold mr-1.5">2.</span>No app do banco, entre em <b className="text-white">Pix → Pix copia e cola</b></li>
            <li><span className="text-blue-400 font-bold mr-1.5">3.</span>Cole, confira o valor e pague</li>
          </ol>

          <p className="text-[#666] text-xs mt-4 mb-1.5">Código Pix copia e cola</p>
          <p className="text-[#e5e5e5] text-[13px] leading-relaxed font-mono break-all bg-[#0a0a0a] border border-[#262626] rounded-xl px-3 py-3 select-all">{pix.payload}</p>
        </div>

        <div className="card p-5 text-center order-2 sm:order-1">
          <p className="text-[#888] text-xs">Vai pagar por outro aparelho? Escaneie o QR Code</p>
          <div className="mx-auto mt-4 w-52 h-52 sm:w-56 sm:h-56 bg-white rounded-2xl p-3 flex items-center justify-center">
            {qr ? <img src={qr} alt="QR Code do Pix" className="w-full h-full" /> : (
              <div className="w-5 h-5 border-2 border-[#ddd] border-t-blue-500 rounded-full animate-spin" />
            )}
          </div>
        </div>
      </div>

      {pix.policy && (
        <div className="bg-yellow-900/10 border border-yellow-800/30 rounded-xl px-4 py-3">
          <p className="text-yellow-400/90 text-xs font-semibold mb-1">Cancelamento e reembolso</p>
          <p className="text-[#999] text-xs leading-relaxed whitespace-pre-line">{pix.policy}</p>
        </div>
      )}

      {error && (
        <div className="bg-red-900/20 border border-red-900/40 rounded-xl px-4 py-3">
          <p className="text-red-400 text-sm">{error}</p>
        </div>
      )}

      <button type="button" onClick={handlePaid} disabled={sending}
        className="flex items-center justify-center gap-2 w-full py-3.5 rounded-xl bg-green-600 hover:bg-green-500 text-white font-semibold text-sm transition-colors disabled:opacity-50">
        {sending ? 'Enviando...' : 'Já paguei — enviar comprovante'}
      </button>
      <p className="text-[#444] text-[11px] text-center">
        Depois de pagar, toque acima e mande o comprovante para o Ryann no WhatsApp. Seu horário fica guardado até ele conferir.
      </p>
    </div>
  );
}
