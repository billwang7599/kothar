const statusEl = document.getElementById('status')
const form = document.getElementById('pair')
const codeEl = document.getElementById('code')
const unpairButton = document.getElementById('unpair')

const WORDS = {
  unpaired: 'Not connected to Kothar yet.',
  connecting: 'Connecting to Kothar…',
  connected: 'Connected to Kothar.',
  offline: 'Can’t reach Kothar. Open Kothar and this connects on its own.',
  wrongCode: 'Kothar didn’t take this pairing code.',
}

function show(answer) {
  const state = answer.ok ? answer.status : 'error'
  statusEl.textContent = answer.ok ? WORDS[answer.status] ?? answer.status : answer.error
  document.body.dataset.state = state
  // Connected, the code is done with: only Unpair stays. Otherwise a code can be pasted (a new one, after a refusal).
  form.hidden = state === 'connected'
  unpairButton.hidden = answer.status === 'unpaired'
}

const ask = (message) => chrome.runtime.sendMessage(message).then(show)

form.addEventListener('submit', (event) => {
  event.preventDefault()
  void ask({ type: 'pair', code: codeEl.value }).then(() => {
    codeEl.value = ''
    setTimeout(() => void ask({ type: 'status' }), 800)
  })
})
unpairButton.addEventListener('click', () => void ask({ type: 'unpair' }))
void ask({ type: 'status' })
setInterval(() => void ask({ type: 'status' }), 2000)
