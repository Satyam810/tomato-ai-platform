import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, reply } from './http-fixture.ts'
import { protect } from '../server/guard.ts'

test('Hindi and Hinglish identifiers reach only the adapter in masked form', async () => {
  const inputs = [
    ['मेरा फ़ोन नंबर नौ आठ सात छह पाँच चार तीन दो एक शून्य है।', 'मेरा फ़ोन नंबर [PHONE] है।'],
    ['Mobile hai nau aath saat chhe paanch chaar teen do ek zero', 'Mobile hai [PHONE]'],
    ['फोन: नौ ८ सात ६ पांच ४ तीन २ एक ०', 'फोन: [PHONE]'],
    ['आधार नंबर एक दो तीन चार पांच छह सात आठ नौ शून्य एक दो', 'आधार नंबर [AADHAAR]'],
    ['aadhar no: ek do teen chaar panch chhe saat aath nau zero ek do', 'aadhar no: [AADHAAR]'],
    ['मोबाइल ९८७६५-४३२१० है।', 'मोबाइल [PHONE] है।'],
    ['PAN abcde१२३४f aur mail inbox@example.test', 'PAN [PAN] aur mail [EMAIL]'],
  ]
  const observed: string[] = []
  const lab = await harness(async (_, b) => {
    observed.push(b.messages[0].content!)
    return reply('ok')
  })
  try {
    const { api_key } = lab.db.create({})
    for (const [i, [text, expected]] of inputs.entries()) {
      const { t } = await lab.chat(api_key, text)
      assert.equal(t.status, 200)
      assert.equal(observed[i], expected.normalize('NFKC'))
      assert.equal(t.cache, 'bypass')
      assert.ok(Object.keys(t.redacted).length)
      assert.ok(!JSON.stringify(lab.db.traces()).includes(text))
    }
    for (const plain of [
      'मोबाइल दो दिन में आया',
      'phone ek do teen',
      'आधार कार्ड कब आएगा?',
      'एक दो तीन चार पांच छह सात आठ नौ शून्य',
      'TM-1042',
      'mobile cover ek aur do pack',
    ]) {
      assert.deepEqual(protect(plain), { value: plain, counts: {} })
    }
    console.log('PASS 7 redaction fixtures and 6 benign controls, synthetic loopback')
  } finally {
    await lab.close()
  }
})
