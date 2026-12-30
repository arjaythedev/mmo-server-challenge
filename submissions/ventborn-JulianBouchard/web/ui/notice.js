import { byId } from './page.js'

let hideAt = 0

export function tell(text, ms = 4000) {
  byId('tell').textContent = text
  byId('tell').hidden = false
  hideAt = performance.now() + ms
}

export function hideNotice() {
  byId('tell').hidden = true
}

export function hideExpiredNotice(now) {
  if (!hideAt || now <= hideAt) return
  hideAt = 0
  hideNotice()
}
