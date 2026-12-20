// Testes unitários do gerador de Pix (BR Code). Não precisa de servidor nem banco.
// Rodar: node test-pix.js
const assert = require('node:assert/strict');
const { crc16, cleanText, normalizePixKey, txidFor, buildPixPayload } = require('./src/utils/pix');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name}\n     ${e.message}`); }
}

// Lê um TLV (ID 2 + tamanho 2 + valor) para conferir o payload campo a campo
function parseTLV(s) {
  const out = {};
  let i = 0;
  while (i < s.length) {
    const id = s.slice(i, i + 2);
    const len = Number(s.slice(i + 2, i + 4));
    out[id] = s.slice(i + 4, i + 4 + len);
    i += 4 + len;
  }
  return out;
}

console.log('\n── CRC16 ─────────────────────────');
t('vetor padrão CCITT-FALSE ("123456789" → 29B1)', () => assert.equal(crc16('123456789'), '29B1'));
t('exemplo do manual do Banco Central (QR estático → 1D3D)', () => assert.equal(
  crc16('00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304'),
  '1D3D'
));
t('sempre 4 dígitos hexa maiúsculos', () => assert.match(crc16(''), /^[0-9A-F]{4}$/));

console.log('\n── PAYLOAD ───────────────────────');
const payload = buildPixPayload({ key: '+5511999998888', name: 'Ryann França', city: 'Rio de Janeiro', amount: 45, txid: txidFor(123) });
const f = parseTLV(payload);
t('começa com formato 01', () => assert.equal(f['00'], '01'));
t('conta Pix com GUI e chave', () => {
  const m = parseTLV(f['26']);
  assert.equal(m['00'], 'br.gov.bcb.pix');
  assert.equal(m['01'], '+5511999998888');
});
t('moeda 986 e país BR', () => { assert.equal(f['53'], '986'); assert.equal(f['58'], 'BR'); });
t('valor com 2 casas', () => assert.equal(f['54'], '45.00'));
t('valor quebrado sem erro de arredondamento', () => {
  const p = parseTLV(buildPixPayload({ key: 'a@b.co', name: 'X', city: 'Y', amount: 0.1 + 0.2, txid: 'T1' }));
  assert.equal(p['54'], '0.30');
});
t('txid AVANCE123 no campo 62/05', () => assert.equal(parseTLV(f['62'])['05'], 'AVANCE123'));
t('nome sem acento e maiúsculo', () => assert.equal(f['59'], 'RYANN FRANCA'));
t('cidade cortada em 15', () => assert.equal(f['60'], 'RIO DE JANEIRO'));
t('CRC confere com o corpo', () => {
  assert.equal(payload.slice(-8, -4), '6304');
  assert.equal(payload.slice(-4), crc16(payload.slice(0, -4)));
});
t('sem valor → erro', () => assert.throws(() => buildPixPayload({ key: 'k', name: 'a', city: 'b', amount: 0 })));
t('sem chave → erro', () => assert.throws(() => buildPixPayload({ key: '', name: 'a', city: 'b', amount: 10 })));

console.log('\n── LIMITES ───────────────────────');
t('nome com mais de 25 é cortado', () => assert.equal(cleanText('Barbearia dos Irmãos Avance Ltda ME', 25).length <= 25, true));
t('cidade com mais de 15 é cortada', () => assert.equal(cleanText('São João de Meriti Centro', 15), 'SAO JOAO DE MER'));
t('caractere estranho vira espaço', () => assert.equal(cleanText("Barbearia's Avance!", 25), 'BARBEARIA S AVANCE'));
t('txid só alfanumérico e até 25', () => {
  assert.equal(txidFor(42), 'AVANCE42');
  assert.ok(txidFor(12345678901234567890).length <= 25);
});

console.log('\n── CHAVES ────────────────────────');
t('telefone ganha +55', () => assert.equal(normalizePixKey('phone', '(11) 99999-8888'), '+5511999998888'));
t('telefone já com 55', () => assert.equal(normalizePixKey('phone', '5511999998888'), '+5511999998888'));
t('CPF só dígitos', () => assert.equal(normalizePixKey('cpf', '123.456.789-09'), '12345678909'));
t('CNPJ só dígitos', () => assert.equal(normalizePixKey('cnpj', '12.345.678/0001-95'), '12345678000195'));
t('e-mail minúsculo', () => assert.equal(normalizePixKey('email', ' Ryann@Gmail.com '), 'ryann@gmail.com'));
t('aleatória (UUID)', () => assert.equal(normalizePixKey('random', '123E4567-E89B-12D3-A456-426655440000'), '123e4567-e89b-12d3-a456-426655440000'));
t('CPF curto → erro', () => assert.throws(() => normalizePixKey('cpf', '123')));
t('tipo desconhecido → erro', () => assert.throws(() => normalizePixKey('xyz', '123')));

console.log('\n── LER CÓDIGO DO BANCO ───────────');
// Código fictício no formato do QR fixo de banco (sem valor, txid do banco)
const { tlv, parsePixCode } = require('./src/utils/pix');
const fakeBody = tlv('00', '01') + tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', '+5511999998888')) +
  tlv('52', '0000') + tlv('53', '986') + tlv('58', 'BR') + tlv('59', 'Fulano Teste') + tlv('60', 'Sao Paulo') +
  tlv('62', tlv('05', 'daqr0000000000')) + '6304';
const fakeCode = fakeBody + crc16(fakeBody);
t('extrai chave, tipo, nome e cidade', () => assert.deepEqual(parsePixCode(fakeCode),
  { key: '+5511999998888', keyType: 'phone', receiverName: 'Fulano Teste', city: 'Sao Paulo' }));
t('aceita com espaços em volta', () => assert.equal(parsePixCode(`  ${fakeCode}\n`).key, '+5511999998888'));
t('CRC errado → erro', () => assert.throws(() => parsePixCode(fakeCode.slice(0, -4) + '0000'), /CRC/));
t('colado pela metade → erro', () => assert.throws(() => parsePixCode(fakeCode.slice(0, 40))));
t('lê de volta o que o gerador monta', () => {
  const back = parsePixCode(buildPixPayload({ key: 'fulano@exemplo.com', name: 'Fulano', city: 'Rio', amount: 50, txid: 'AVANCE7' }));
  assert.equal(back.key, 'fulano@exemplo.com');
  assert.equal(back.keyType, 'email');
});

console.log(`\n${pass} ok · ${fail} falha(s)\n`);
process.exit(fail ? 1 : 0);
