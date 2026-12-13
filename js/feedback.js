(() => {
  let activeTimer = null;

  function hide(container) {
    if (activeTimer) window.clearTimeout(activeTimer);
    activeTimer = null;
    container.hidden = true;
    container.replaceChildren();
  }

  function show(container, message, isError = false) {
    if (!container) return;
    if (activeTimer) window.clearTimeout(activeTimer);
    activeTimer = null;

    const text = document.createElement('span');
    text.className = 'admin-alert-message';
    text.textContent = String(message ?? '');

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'admin-alert-close';
    close.setAttribute('aria-label', 'Fermer la notification');
    close.textContent = '×';
    close.addEventListener('click', () => hide(container), { once: true });

    container.replaceChildren(text, close);
    container.classList.toggle('is-error', Boolean(isError));
    container.dataset.state = isError ? 'error' : 'success';
    container.setAttribute('role', isError ? 'alert' : 'status');
    container.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    container.hidden = false;

    // Keep errors visible until dismissed; confirmations close automatically.
    if (!isError) activeTimer = window.setTimeout(() => hide(container), 6000);
  }

  window.tourneoFeedback = { show, hide };
})();
