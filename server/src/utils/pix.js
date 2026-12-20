// Pix "copia e cola" / QR estático (BR Code, padrão EMV do Banco Central), sem gateway.
// O dinheiro cai direto na chave do Ryann; o código leva valor exato e um txid por
// agendamento (AVANCE123) para ele bater o comprovante com o horário.

const KEY_TYPES = ['cpf', 'cnpj', 'phone', 'email', 'random'];

// Campo TLV: ID (2) + tamanho (2) + valor
function tlv(id, value) {
  const v = String(value);
  return id + String(v.length).padStart(2, '0') + v;
}

// CRC16-CCITT-FALSE (polinômio 0x1021, início 0xFFFF), como o BR Code exige.
function crc16(str) {
  let crc = 0xffff;
  for (const byte of Buffer.from(str, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

// Nome e cidade: maiúsculas, sem acento, só caracteres seguros, cortado no limite do campo
// (nome 25, cidade 15). Alguns bancos recusam o QR com acento ou acima do limite.
function cleanText(s, max) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 .\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

// Valida e normaliza a chave conforme o tipo escolhido no painel. O tipo é explícito porque
// telefone e CPF têm os mesmos 11 dígitos e não dá para adivinhar.
// Retorna a chave no formato do DICT ou lança Error com mensagem para o painel.
function normalizePixKey(type, raw) {
  const value = String(raw || '').trim();
  const digits = value.replace(/\D/g, '');
  switch (type) {
    case 'cpf':
      if (digits.length !== 11) throw new Error('CPF deve ter 11 dígitos');
      return digits;
    case 'cnpj':
      if (digits.length !== 14) throw new Error('CNPJ deve ter 14 dígitos');
      return digits;
    case 'phone': {
      const local = digits.startsWith('55') && digits.length >= 12 ? digits.slice(2) : digits;
      if (local.length < 10 || local.length > 11) throw new Error('Telefone deve ter DDD + número');
      return `+55${local}`;
    }
    case 'email': {
      const email = value.toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 77) throw new Error('E-mail inválido');
      return email;
    }
    case 'random': {
      const uuid = value.toLowerCase();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid)) throw new Error('Chave aleatória inválida');
      return uuid;
    }
    default:
      throw new Error('Tipo de chave inválido');
  }
}

// txid do agendamento: só letras e números, até 25 caracteres.
function txidFor(appointmentId) {
  return `AVANCE${appointmentId}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 25);
}

// Monta o payload "copia e cola". amount em reais (número).
function buildPixPayload({ key, name, city, amount, txid }) {
  if (!key) throw new Error('Chave Pix ausente');
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) throw new Error('Valor inválido');
  const tx = String(txid || '***').replace(/[^A-Za-z0-9*]/g, '').slice(0, 25) || '***';

  const merchant = tlv('00', 'br.gov.bcb.pix') + tlv('01', key);
  const body =
    tlv('00', '01') +
    tlv('26', merchant) +
    tlv('52', '0000') +
    tlv('53', '986') +
    tlv('54', value.toFixed(2)) +
    tlv('58', 'BR') +
    tlv('59', cleanText(name, 25) || 'RECEBEDOR') +
    tlv('60', cleanText(city, 15) || 'BRASIL') +
    tlv('62', tlv('05', tx)) +
    '6304';
  return body + crc16(body);
}

// Lê campos TLV de um trecho do BR Code. Lança erro se a estrutura estiver quebrada.
function parseTLV(s) {
  const out = {};
  let i = 0;
  while (i < s.length) {
    const id = s.slice(i, i + 2);
    const len = Number(s.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(id) || !Number.isInteger(len) || i + 4 + len > s.length) throw new Error('Código Pix inválido');
    out[id] = s.slice(i + 4, i + 4 + len);
    i += 4 + len;
  }
  return out;
}

// Infere o tipo de uma chave lida de um código Pix (lá ela já vem no formato do DICT,
// então telefone tem +55 e não confunde com CPF).
function keyTypeOf(key) {
  if (/^\+55\d{10,11}$/.test(key)) return 'phone';
  if (/^\d{11}$/.test(key)) return 'cpf';
  if (/^\d{14}$/.test(key)) return 'cnpj';
  if (/@/.test(key)) return 'email';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)) return 'random';
  return '';
}

// Lê o "Pix copia e cola" que o próprio banco do Ryann gera (QR fixo dele) e devolve
// chave, tipo, nome e cidade. Confere o CRC para não aceitar código colado pela metade.
function parsePixCode(code) {
  const s = String(code || '').trim();
  if (s.length < 30 || s.slice(-8, -4) !== '6304') throw new Error('Código Pix inválido');
  if (crc16(s.slice(0, -4)) !== s.slice(-4).toUpperCase()) throw new Error('Código Pix incompleto ou alterado (CRC não confere)');
  const f = parseTLV(s.slice(0, -8));
  const m = parseTLV(f['26'] || '');
  if ((m['00'] || '').toLowerCase() !== 'br.gov.bcb.pix' || !m['01']) throw new Error('Este código não tem chave Pix');
  const keyType = keyTypeOf(m['01']);
  if (!keyType) throw new Error('Tipo de chave não reconhecido');
  return { key: m['01'], keyType, receiverName: f['59'] || '', city: f['60'] || '' };
}

module.exports = { KEY_TYPES, tlv, crc16, cleanText, normalizePixKey, txidFor, buildPixPayload, parsePixCode, keyTypeOf };
