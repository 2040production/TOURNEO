(() => {
  'use strict';
  const media = matchMedia('(max-width:850px)');
  function init() {
    initSubmenus();
    document.querySelectorAll('.workspace-tabs-mobile, .driver-mobile-nav, #collabMobileNav').forEach(nav => {
      const hint = document.createElement('span');
      hint.className = 'tourneo-swipe-hint';
      hint.setAttribute('aria-hidden', 'true');
      hint.textContent = 'Glisser ›';
      document.body.append(hint);
      let frame = 0;
      function update() {
        frame = 0;
        const rect = nav.getBoundingClientRect();
        const visible = media.matches && rect.width > 0 && rect.height > 0 &&
          nav.scrollWidth - nav.clientWidth - nav.scrollLeft > 3;
        hint.classList.toggle('is-visible', visible);
        if (visible) {
          hint.style.right = Math.max(12, innerWidth - rect.right + 4) + 'px';
          hint.style.bottom = Math.max(0, innerHeight - rect.top + 6) + 'px';
        }
      }
      function schedule() {
        if (!frame) frame = requestAnimationFrame(update);
      }
      nav.addEventListener('scroll', schedule, { passive:true });
      window.addEventListener('resize', schedule);
      media.addEventListener('change', schedule);
      if (window.ResizeObserver) new ResizeObserver(schedule).observe(nav);
      new MutationObserver(schedule).observe(nav, { childList:true, subtree:true, attributes:true, attributeFilter:['hidden'] });
      schedule();
    });
  }
  function initSubmenus() {
    document.querySelectorAll('.orders-workflow-tabs, .driver-command-tabs, .request-tabs, .collab-tool-tabs').forEach(nav => {
      if (nav.matches('.orders-main-tabs,[data-subview-tabs=dashboard]') || nav.children.length < 3) return;
      const hint = document.createElement('span');
      hint.className = 'tourneo-subnav-hint';
      hint.textContent = 'Glisser pour voir la suite ›';
      hint.setAttribute('aria-hidden', 'true');
      hint.hidden = true;
      nav.insertAdjacentElement('afterend', hint);
      let frame = 0;
      function update() {
        frame = 0;
        const mobile = media.matches && nav.getBoundingClientRect().width > 0;
        nav.classList.toggle('tourneo-subnav-scroll', mobile);
        hint.hidden = !mobile || nav.scrollWidth - nav.clientWidth - nav.scrollLeft <= 3;
      }
      function schedule() { if (!frame) frame = requestAnimationFrame(update); }
      nav.addEventListener('scroll', schedule, {passive:true});
      window.addEventListener('resize', schedule);
      media.addEventListener('change', schedule);
      if (window.ResizeObserver) new ResizeObserver(schedule).observe(nav);
      schedule();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once:true});
  else init();
})();
