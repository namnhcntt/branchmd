import { assert, mockEditorHost, test } from 'orca/testing'
import { mergeText } from '../../editor/core.js'

test('an agent write and a map edit both survive the save', async () => {
  const host = mockEditorHost({ text: '# A\n\n- one\n- two\n- three\n' })
  const doc = await orca.document!.session<string>({ merge: mergeText })
  doc.change('# A\n\n- one\n- two\n- THREE\n')
  host.replace('# Agent\n\n- one\n- two\n- three\n')
  await host.flush()
  assert.equal(host.text, '# Agent\n\n- one\n- two\n- THREE\n')
  doc.dispose()
  host.dispose()
})
