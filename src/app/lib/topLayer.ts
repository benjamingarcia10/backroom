let displayTransitions: boolean | undefined

/**
 * Firefox parses `transition-behavior: allow-discrete` without transitioning
 * `display`, so `CSS.supports` alone gives a wrong yes. This probes the
 * behaviour itself.
 */
function canTransitionDisplay(): boolean {
  if (displayTransitions !== undefined) return displayTransitions
  if (!CSS.supports('transition-behavior', 'allow-discrete')) return (displayTransitions = false)
  const probe = document.createElement('div')
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;'
  document.body.appendChild(probe)
  void getComputedStyle(probe).display
  probe.style.display = 'none'
  displayTransitions = getComputedStyle(probe).display === 'block'
  probe.remove()
  return displayTransitions
}

function animatesExitNatively(): boolean {
  return CSS.supports('overlay', 'auto') && canTransitionDisplay()
}

/**
 * Closes a dialog with its exit transition. Where the browser cannot keep a
 * closing element in the top layer, `data-closing` plays the same transition
 * first and the dialog closes once it has settled.
 */
export async function closeDialog(dialog: HTMLDialogElement): Promise<void> {
  if (!dialog.open) return
  if (!animatesExitNatively()) {
    dialog.setAttribute('data-closing', '')
    const animations = dialog.getAnimations({ subtree: true })
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((animation) => animation.finished)),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ])
    }
    if (!dialog.hasAttribute('data-closing')) return
    dialog.removeAttribute('data-closing')
  }
  dialog.close()
}
