/** Scroll the Sources panel to one entry and highlight it briefly. */
export function highlightSource(id: string): void {
  const el = document.getElementById(`source-${id}`)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.add('source-highlight')
  window.setTimeout(() => el.classList.remove('source-highlight'), 2500)
}
